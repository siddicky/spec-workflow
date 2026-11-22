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
TD=${RT_TD:-${0:A:h}}
export REVIEW_TRACKER_COMPANION_ROOT=${REVIEW_TRACKER_COMPANION_ROOT:-$TD/../companions}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
SRC=${SRC:-$TD/../server/review-tracker.mjs}
T=/tmp/rt-v19
rm -rf $T && mkdir -p $T/p1 $T/p2 $T/p3
cp "$SRC" $T/server.mjs
cp "$(dirname $SRC)/jev.mjs" "$(dirname $SRC)/impl.mjs" "$(dirname $SRC)/prompts.mjs" "$(dirname $SRC)/jev-integrity.mjs" "$(dirname $SRC)/test-paths.mjs" "$(dirname $SRC)/gate-model.mjs" "$(dirname $SRC)/workspace.mjs" "$(dirname $SRC)/ports.mjs" "$(dirname $SRC)/experiment.mjs" "$(dirname $SRC)/ready-time.mjs" "$(dirname $SRC)/orchestration.mjs" "$(dirname $SRC)/orbstack.mjs" $T/
ln -s "$(dirname $SRC)/node_modules" $T/node_modules
echo '{}' > $T/runs-index.json

source $TD/rt-persist.zsh
rt_start $T/server.mjs $T/stderr.log
trap rt_stop EXIT
pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:500}"; fi }
checkeq() { if [[ "$3" == "$2" ]]; then pass=$((pass+1)); print -r -- "PASS: $1"; else fail=$((fail+1)); print -r -- "FAIL: $1"; print -r -- "  want exactly: $2"; print -r -- "  got: ${3:0:600}"; fi }
checknot() { if [[ "$3" != *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  must NOT contain: $2\n  got: ${3:0:500}"; fi }

RID=$(rt create_run '{"name":"v19","lanes":["claude",{"lane":"codex","role":"verify"},{"lane":"muse","role":"discover"},{"lane":"grok","role":"discover"}],"base_dir":"/tmp/rt-v19/p1","cycle_cap":3,"snapshot":"s1","confirmation_scope":"full"}' | jq -r .run_id)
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

print "== the cap is hard: no cycle 4; close_run carries the residue =="
check "next_cycle refuses past the cap" 'cycle 3 is the last allowed by cycle_cap 3' "$(rt next_cycle "{\"run_id\":\"$RID\"}")"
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
rt assign_task "{\"run_id\":\"$FID\",\"lane\":\"grok\",\"prompt_file\":\"/tmp/rt-v19/p4/g.md\"}" >/dev/null
OUT=$(rt record_result "{\"run_id\":\"$FID\",\"lane\":\"grok\",\"exit_code\":1}")
check "second death: failed over to the backup" '"to": "codex-attack"' "$OUT"
check "the backup lane exists with the same lens and its tuning" '{"role":"attack","effort":"high","backup_for":"grok"}' "$(rt get_run "{\"run_id\":\"$FID\"}" | jq -c '.lanes["codex-attack"] | {role,effort,backup_for}')"
check "the primary is retired" 'failed over to codex-attack, which holds this lens now' "$(rt assign_task "{\"run_id\":\"$FID\",\"lane\":\"grok\",\"prompt_file\":\"/tmp/rt-v19/p4/g.md\"}")"
print "attack (backup)" > $T/p4/ca.md
CA=$(rt assign_task "{\"run_id\":\"$FID\",\"lane\":\"codex-attack\",\"prompt_file\":\"/tmp/rt-v19/p4/ca.md\"}")
check "the companion command carries the idle heartbeat for codex" "--idle-timeout-sec 900" "$CA"
rt record_result "{\"run_id\":\"$FID\",\"lane\":\"codex-attack\",\"dead\":true}" >/dev/null
rt record_result "{\"run_id\":\"$FID\",\"lane\":\"codex\",\"dead\":true}" >/dev/null 2>&1
rt next_cycle "{\"run_id\":\"$FID\",\"force\":true}" >/dev/null

print "== next_action drives a run end to end (no prose to interpret) =="
NID=$(rt create_run '{"name":"driven","lanes":[{"lane":"claude","role":"verify"},{"lane":"muse","role":"discover"}],"base_dir":"/tmp/rt-v19/p6","cycle_cap":2,"snapshot":"n1","confirmation_scope":"full"}' | jq -r .run_id)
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

print "== next_action never loops: a contested finding goes to cross-examination, then adjudication =="
CID=$(rt create_run '{"name":"contested","lanes":[{"lane":"claude","role":"verify"},{"lane":"muse","role":"discover"},{"lane":"codex","role":"discover"}],"base_dir":"/tmp/rt-v19/p9"}' | jq -r .run_id)
for l in claude muse codex; do rt abandon_lane "{\"run_id\":\"$CID\",\"lane\":\"$l\"}" >/dev/null; done
rt ledger_add "{\"run_id\":\"$CID\",\"severity\":\"MAJOR\",\"description\":\"x\",\"lane\":\"claude\"}" >/dev/null
rt ledger_add "{\"run_id\":\"$CID\",\"severity\":\"MAJOR\",\"description\":\"x again\",\"lane\":\"muse\",\"duplicate_of\":\"F-001\"}" >/dev/null
rt attest "{\"run_id\":\"$CID\",\"lane\":\"codex\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"REFUTE\",\"evidence\":\"guarded at q.py:9\"}]}" >/dev/null
O1=$(rt next_action "{\"run_id\":\"$CID\"}" | jq -c '[.now[].tool]'); O2=$(rt next_action "{\"run_id\":\"$CID\"}" | jq -c '[.now[].tool]')
checknot "contested (re-discovered and refuted): not sent to apply_consensus" 'apply_consensus' "$O1"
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
check "list_runs reports the running server's version: the skills read it before create_run / create_impl_run (a 1.9.0 server ignores min_server_version and reports none)" "\"server_version\": \"$VER\"" "$(rt list_runs '{}')"
check "create_impl_run refuses an older server before reading anything" "older than min_server_version 99.1" "$(rt create_impl_run '{"plan_path":"/nonexistent/p.plan.md","repo":"/nonexistent","path_env":"/usr/bin","min_server_version":"99.1"}')"
OUT=$(rt create_run '{"name":"v","lanes":["claude"],"base_dir":"/tmp/rt-v19/p20","min_server_version":"1.0.0"}')
VID=$(print -r -- "$OUT" | jq -r .run_id)
check "an older minimum passes" 'r-' "$VID"
check "a malformed version is refused" 'min_server_version must be a version string' "$(rt create_run '{"name":"v","lanes":["claude"],"base_dir":"/tmp/rt-v19/p20","min_server_version":"latest"}')"
check "the run stores the server version it was created under" "$VER" "$(rt get_run "{\"run_id\":\"$VID\"}" | jq -r .server_version)"

# Exercise the actual guard with the minimum advertised by the installed skill.
# Simulate a still-running pre-fix tracker by changing only its reported version.
MIN=$($NODE --input-type=module -e 'import fs from "node:fs"; const s=fs.readFileSync(process.argv[1],"utf8"); console.log(s.match(/min_server_version: "([0-9.]+)"/)[1]);' $TD/../../skills/spec-ralph/SKILL.md)
checkeq "spec-ralph requires the OrbStack evidence version" '1.17.0' "$MIN"
checkeq "current tracker advertises the required version" "$MIN" "$(rt list_runs '{}' | jq -r .server_version)"
rt_stop
cp $T/server.mjs $T/current-server.mjs
$NODE --input-type=module -e 'import fs from "node:fs"; const p=process.argv[1]; fs.writeFileSync(p,fs.readFileSync(p,"utf8").replace(/const SERVER_VERSION = "[^"]+"/, `const SERVER_VERSION = "1.11.0"`));' $T/server.mjs
rt_start $T/server.mjs $T/stderr.log
checkeq "pre-fix tracker reports its old version" '1.11.0' "$(rt list_runs '{}' | jq -r .server_version)"
ARGS=$(jq -nc --arg min "$MIN" '{plan_path:"/nonexistent/p.plan.md",repo:"/nonexistent",path_env:"/usr/bin",min_server_version:$min}')
check "pre-fix tracker refuses the installed skill before opening a plan" "is 1.11.0, older than min_server_version $MIN" "$(rt create_impl_run "$ARGS")"
rt_stop
mv $T/current-server.mjs $T/server.mjs
rt_start $T/server.mjs $T/stderr.log
check "updated tracker accepts the skill version and proceeds to plan validation" 'plan not readable: /nonexistent/p.plan.md' "$(rt create_impl_run "$ARGS")"

print "== carry_from: a restarted review seeds its ledger from a closed run =="
sha() { shasum -a 256 "$1" | cut -d' ' -f1; }
SID=$(rt create_run '{"name":"src","lanes":[{"lane":"claude","role":"verify"},{"lane":"muse","role":"discover"},{"lane":"codex","role":"discover"}],"base_dir":"/tmp/rt-v19/p11","cycle_cap":3,"confirmation_scope":"full"}' | jq -r .run_id)
SL() { rt ledger_add "$(jq -nc --arg r $SID --arg s "$1" --arg d "$2" --arg l "$3" --argjson x "${4:-{\}}" '{run_id:$r,severity:$s,description:$d,lane:$l} + $x')"; }
SL MAJOR "rollback missing for the step 3 migration [same:zz]" muse '{"repro":"plan:30"}' >/dev/null   # F-001 fixed + attested FIXED
SL MAJOR "step 5 never checks the queue depth limit [same:gap]" muse >/dev/null                     # F-002 left unadjudicated
SL MINOR "naming" claude >/dev/null                                                                  # F-003 STALE
rt apply_consensus "{\"run_id\":\"$SID\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$SID\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":1,\"note\":\"rollback added\"}" >/dev/null
rt attest "{\"run_id\":\"$SID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"plan:31 rolls back\"}]}" >/dev/null
rt adjudicate "{\"run_id\":\"$SID\",\"finding_id\":\"F-003\",\"disposition\":\"STALE\"}" >/dev/null
rt next_cycle "{\"run_id\":\"$SID\",\"force\":true}" >/dev/null
SL CRITICAL "migration rollback drops rows [same:zz]" codex '{"repro":"plan:44"}' >/dev/null           # F-004 fixed in cycle 2, never attested
rt apply_consensus "{\"run_id\":\"$SID\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$SID\",\"finding_id\":\"F-004\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":2,\"note\":\"fixed\"}" >/dev/null
check "an open run cannot be carried" 'still open — close_run it first' "$(rt create_run "{\"name\":\"n\",\"lanes\":[\"claude\"],\"base_dir\":\"/tmp/rt-v19/p13\",\"carry_from\":\"$SID\"}")"
rt close_run "{\"run_id\":\"$SID\",\"reason\":\"restarting after a plan rewrite\",\"force\":true}" >/dev/null
mkdir -p $T/impl
print -r -- '{"kind":"implement","run_id":"i-fake","lanes":[],"status":"closed"}' > $T/impl/tracker.json
jq --arg p "$T/impl/tracker.json" '. + {"i-fake": {name:"impl", mode:"implement", kind:"implement", base_dir:"/tmp/rt-v19/impl", state_path:$p, created_at:"2026-11-01T00:00:00.000Z", status:"closed"}, "r-gone": {name:"gone", mode:"adversary", base_dir:"/tmp/rt-v19/gone", state_path:"/tmp/rt-v19/gone/tracker.json", created_at:"2026-11-01T00:00:00.000Z", status:"closed"}}' $T/runs-index.json > $T/idx.tmp && mv $T/idx.tmp $T/runs-index.json
check "carry_from: an unknown run is refused" 'carry_from: unknown run_id "r-nope"' "$(rt create_run '{"name":"n","lanes":["claude"],"base_dir":"/tmp/rt-v19/p13","carry_from":"r-nope"}')"
check "…an implementation run is refused" 'carry_from: run i-fake is an implementation run' "$(rt create_run '{"name":"n","lanes":["claude"],"base_dir":"/tmp/rt-v19/p13","carry_from":"i-fake"}')"
check "…a run whose state file cannot be read is refused" 'carry_from: state file unreadable for r-gone' "$(rt create_run '{"name":"n","lanes":["claude"],"base_dir":"/tmp/rt-v19/p13","carry_from":"r-gone"}')"
mkdir -p $T/p13; print "# plan v1\nstep 1\nstep 2\nstep 3\n" > $T/p13/plan.md
OUT=$(rt create_run "$(jq -nc --arg s $SID --arg h $(sha $T/p13/plan.md) '{name:"restart",lanes:[{lane:"claude",role:"verify"},{lane:"muse",role:"discover"},{lane:"grok",role:"discover"}],base_dir:"/tmp/rt-v19/p13",cycle_cap:3,carry_from:$s,snapshot:$h,artifact_path:"/tmp/rt-v19/p13/plan.md"}')")
NRID=$(print -r -- "$OUT" | jq -r .run_id)
check "carried: counts, the open ones by id, ids continue after them" '{"findings":4,"open":2,"open_ids":["F-002","F-004"],"next_finding_id":"F-005"}' "$(print -r -- "$OUT" | jq -c '.carried | {findings,open,open_ids,next_finding_id}')"
check "ledger_text for the verify lanes marks the carried fix" "F-001 MAJOR [ADOPTED, fixed, attested FIXED by claude, carried from earlier run $SID]" "$(print -r -- "$OUT" | jq -r .ledger_text)"
OUT=$(rt get_run "{\"run_id\":\"$NRID\"}")
check "get_run: carried ids, dispositions, notes, attestations intact" '["F-001","ADOPTED","rollback added","FIXED"]' "$(print -r -- "$OUT" | jq -c '.findings[0] | [.id,.disposition,.disposition_note,.attestations[-1].stance]')"
check "…marked carried_from with the source cycles kept" "{\"carried_from\":\"$SID\",\"carried_cycles\":{\"cycle_added\":2,\"cycle_fixed\":2}}" "$(print -r -- "$OUT" | jq -c '.findings[3] | {carried_from,carried_cycles}')"
OUT=$(rt gate_status "{\"run_id\":\"$NRID\"}")
check "an open carried finding holds: unadjudicated" 'unadjudicated CRITICAL/MAJOR finding(s): F-002' "$OUT"
check "…and a carried fix with no FIXED attestation" "F-004(fixed in $SID, no FIXED attestation yet)" "$OUT"
rt attest "{\"run_id\":\"$NRID\",\"lane\":\"muse\",\"attestations\":[{\"finding_id\":\"F-004\",\"stance\":\"FIXED\",\"evidence\":\"plan:44 keeps rows\"}]}" >/dev/null
check "a FIXED attestation in this run counts after a carried fix from a later source cycle" '[]' "$(rt gate_status "{\"run_id\":\"$NRID\"}" | jq -c .unresolved_must_fix)"
NL() { rt ledger_add "$(jq -nc --arg r $NRID --arg s "$1" --arg d "$2" --arg l "$3" --argjson x "${4:-{\}}" '{run_id:$r,severity:$s,description:$d,lane:$l} + $x')"; }
check "new findings continue the id sequence" '"id": "F-005"' "$(NL MAJOR "the queue depth limit in step 5 is never checked [same:gap]" muse)"
NL MAJOR "step 2 writes before the lock [near:x]" grok '{"repro":"plan:2"}' >/dev/null   # F-006
OUT=$( ( export REVIEW_TRACKER_JEV_FAKE=1; rt jev_find_duplicates "{\"run_id\":\"$NRID\"}" ) )
check "jev_find_duplicates pairs a new finding with the carried one it re-reports (same lane id, other run)" '{"finding_id":"F-005","duplicate_of":"F-002"}' "$(print -r -- "$OUT" | jq -c '.duplicates[] | {finding_id,duplicate_of}')"
checknot "…and skips pairs of two carried findings" 'F-004' "$(print -r -- "$OUT" | jq -c '[.duplicates[], .possible_duplicates[]] | map(.finding_id, .duplicate_of)')"
check "the re-report links into its carried original" '"merged_into": "F-002"' "$(rt link_duplicate "{\"run_id\":\"$NRID\",\"finding_id\":\"F-005\",\"duplicate_of\":\"F-002\"}")"
rt adjudicate "{\"run_id\":\"$NRID\",\"finding_id\":\"F-002\",\"disposition\":\"ADOPTED\",\"cycle_fixed\":1,\"note\":\"limit checked\",\"evidence\":\"plan:5 has no limit check\"}" >/dev/null
rt attest "{\"run_id\":\"$NRID\",\"lane\":\"grok\",\"attestations\":[{\"finding_id\":\"F-002\",\"stance\":\"FIXED\",\"evidence\":\"plan:5\"}]}" >/dev/null
rt apply_consensus "{\"run_id\":\"$NRID\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$NRID\",\"finding_id\":\"F-006\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":1,\"note\":\"lock first\"}" >/dev/null
rt attest "{\"run_id\":\"$NRID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-006\",\"stance\":\"FIXED\",\"evidence\":\"plan:2\"}]}" >/dev/null
OUT=$(rt gate_status "{\"run_id\":\"$NRID\"}")
check "only this run's new must-fix holds for confirmation (a carried one fixed now does not)" 'cycle 1 adopted 1 new CRITICAL/MAJOR (F-006)' "$OUT"
check "lane_stats does not count carried findings again" '1' "$(rt lane_stats "{\"run_id\":\"$NRID\"}" | jq -r '.lanes.grok.findings.total')"
check "the convergence count ignores carried findings and re-reports merged into them (F-005 counts with carried F-002): F-006 only" '"new_must_fix_findings": 1' "$(rt next_cycle "{\"run_id\":\"$NRID\",\"force\":true}")"
# the usual restart: same base_dir, so the source's tracker.json is archived while the new run is created there
rt close_run "{\"run_id\":\"$NRID\",\"reason\":\"restart again\",\"force\":true}" >/dev/null
OUT=$(rt create_run "$(jq -nc --arg s $NRID --arg h $(sha $T/p13/plan.md) '{name:"restart2",lanes:[{lane:"claude",role:"verify"},{lane:"muse",role:"discover"}],base_dir:"/tmp/rt-v19/p13",carry_from:$s,snapshot:$h,artifact_path:"/tmp/rt-v19/p13/plan.md"}')")
RRID=$(print -r -- "$OUT" | jq -r .run_id)
check "same base_dir: the closed run's whole ledger carries (merged duplicate included), ids continue" '{"findings":6,"next_finding_id":"F-007"}' "$(print -r -- "$OUT" | jq -c '.carried | {findings,next_finding_id}')"
check "…the archived source run is still readable, with its whole ledger" "$NRID closed 6" "$(rt get_run "{\"run_id\":\"$NRID\"}" | jq -r '"\(.run_id) \(.status) \(.findings|length)"')"
check "…and its index entry points at the archive" 'tracker-' "$(jq -r --arg r $NRID '.[$r].state_path' $T/runs-index.json)"
# a fresh report that a carried, fixed finding persists must not vanish behind the old FIXED attestation
OUT=$(rt ledger_add "$(jq -nc --arg r $RRID '{run_id:$r,severity:"MAJOR",description:"the step 3 migration still has no rollback",lane:"muse",repro:"plan:30"}')")
check "a new report of a carried defect" '"id": "F-007"' "$OUT"
OUT=$(rt link_duplicate "{\"run_id\":\"$RRID\",\"finding_id\":\"F-007\",\"duplicate_of\":\"F-001\"}")
check "linking it into the carried FIXED original reopens the original" 'reopened F-001' "$OUT"
OUT=$(rt gate_status "{\"run_id\":\"$RRID\"}")
check "…the gate holds it again until a new fix lands" 'F-001(adopted, fix not landed)' "$OUT"
# the reopen is derived from the event order (a report later than the fix); the stored record is history only, and the fix event stays on the finding
check "…the earlier fix (a carried cycle) stays on record, with who reopened it and when" '{"earlier_fix":true,"reopened_by":"F-007","in_cycle":1}' "$(rt get_run "{\"run_id\":\"$RRID\"}" | jq -c '.findings[0] | {earlier_fix:(.cycle_fixed < 1),reopened_by:.reopens[-1].by,in_cycle:.reopens[-1].cycle}')"

print "== carry_from rebases EVERY cycle-numbered field: a finding reopened and re-fixed in the source run is not new in this one =="
# run A fixes F-001; run B carries it, a re-report reopens it (cycle 1) and it is fixed again; run C carries it from B
mkdir -p $T/p21a $T/p21b $T/p21c
AID=$(rt create_run '{"name":"A","lanes":[{"lane":"claude","role":"verify"},{"lane":"muse","role":"discover"},{"lane":"grok","role":"discover"}],"base_dir":"/tmp/rt-v19/p21a","confirmation_scope":"full"}' | jq -r .run_id)
rt ledger_add "{\"run_id\":\"$AID\",\"severity\":\"MAJOR\",\"description\":\"a defect\",\"lane\":\"muse\",\"repro\":\"r\"}" >/dev/null; rt apply_consensus "{\"run_id\":\"$AID\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$AID\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":1,\"note\":\"fixed\"}" >/dev/null
rt attest "{\"run_id\":\"$AID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"e\"}]}" >/dev/null
rt close_run "{\"run_id\":\"$AID\",\"reason\":\"A\",\"force\":true}" >/dev/null
BID=$(rt create_run "{\"name\":\"B\",\"lanes\":[{\"lane\":\"claude\",\"role\":\"verify\"},{\"lane\":\"muse\",\"role\":\"discover\"},{\"lane\":\"grok\",\"role\":\"discover\"}],\"base_dir\":\"/tmp/rt-v19/p21b\",\"confirmation_scope\":\"full\",\"carry_from\":\"$AID\"}" | jq -r .run_id)
check "run B: the re-report of a carried fixed finding reopens it" 'reopened F-001' "$(rt ledger_add "{\"run_id\":\"$BID\",\"severity\":\"MAJOR\",\"description\":\"still there\",\"lane\":\"grok\",\"duplicate_of\":\"F-001\"}")"
rt adjudicate "{\"run_id\":\"$BID\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":1,\"note\":\"fixed again\"}" >/dev/null
rt attest "{\"run_id\":\"$BID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"e2\"}]}" >/dev/null
rt close_run "{\"run_id\":\"$BID\",\"reason\":\"B\",\"force\":true}" >/dev/null
CID2=$(rt create_run "{\"name\":\"C\",\"lanes\":[{\"lane\":\"claude\",\"role\":\"verify\"},{\"lane\":\"muse\",\"role\":\"discover\"},{\"lane\":\"grok\",\"role\":\"discover\"}],\"base_dir\":\"/tmp/rt-v19/p21c\",\"confirmation_scope\":\"full\",\"carry_from\":\"$BID\"}" | jq -r .run_id)
F=$(rt get_run "{\"run_id\":\"$CID2\"}" | jq -c '.findings[0]')
checkeq "every cycle number is re-based below cycle 1 (A's numbers shifted twice)" '{"added":-3,"fixed":-1,"attested":[-3,-1],"reports":[-1],"reopens":[-1],"history":[-3]}' "$(print -r -- "$F" | jq -c '{added:.cycle_added,fixed:.cycle_fixed,attested:[.attestations[].cycle],reports:[.independent_reports[].cycle],reopens:[.reopens[].cycle],history:[.adjudication_history[].cycle_fixed | select(. != null)]}')"
checkeq "…and the source numbers stay as metadata" '{"carried":{"cycle_added":-1,"cycle_fixed":1},"attested":[-1,1],"reopens":[1],"history":[-1]}' "$(print -r -- "$F" | jq -c '{carried:.carried_cycles,attested:[.attestations[].source_cycle],reopens:[.reopens[].source_cycle],history:[.adjudication_history[].source_cycle_fixed | select(. != null)]}')"
for l in claude muse grok; do print x > $T/p21c/$l.md; rt assign_task "{\"run_id\":\"$CID2\",\"lane\":\"$l\",\"prompt_file\":\"/tmp/rt-v19/p21c/$l.md\"}" >/dev/null; print "ok\nVERDICT: SHIP" > $T/p21c/review-run/c1/$l-a1.md; rt record_result "{\"run_id\":\"$CID2\",\"lane\":\"$l\"}" >/dev/null; done
OUT=$(rt gate_status "{\"run_id\":\"$CID2\"}")
checkeq "the carried, reopened and re-fixed finding is not new in this run's cycle 1" '[]' "$(print -r -- "$OUT" | jq -c .new_must_fix_this_cycle)"
checkeq "…so it does not hold the gate" 'OPEN' "$(print -r -- "$OUT" | jq -r .gate)"
checkeq "…and it is not counted in the convergence entry" '0' "$(rt next_cycle "{\"run_id\":\"$CID2\",\"force\":true}" | jq -r '.convergence[0].new_must_fix_findings')"

print "== confirmation_scope=diff: snapshots the tracker can diff =="
mkdir -p $T/p14
print "# plan\n## Steps\n1. add the table\n2. backfill rows\n3. switch reads\n" > $T/p14/plan.md
H1=$(sha $T/p14/plan.md)
DC() { rt create_run "$(jq -nc --argjson x "$1" '{name:"diff",lanes:[{lane:"claude",role:"verify"},{lane:"muse",role:"discover"},{lane:"grok",role:"discover"}],base_dir:"/tmp/rt-v19/p14",cycle_cap:3,require_skeleton:true} + $x')"; }
check "a diff run refuses a snapshot without artifact_path" 'pass artifact_path (the plan file) with snapshot' "$(DC "{\"snapshot\":\"$H1\"}")"
check "the snapshot must be the file's sha256" "hashes to $H1, not snapshot" "$(DC "{\"snapshot\":\"$(print -n x | shasum -a 256 | cut -d' ' -f1)\",\"artifact_path\":\"/tmp/rt-v19/p14/plan.md\"}")"
check "spec-ralph's gate run (convergence_check=false) stays full" 'full' "$(rt get_run "{\"run_id\":\"$WID\"}" | jq -r .confirmation_scope)"
OUT=$(DC "{\"snapshot\":\"$H1\",\"artifact_path\":\"/tmp/rt-v19/p14/plan.md\"}")
DID=$(print -r -- "$OUT" | jq -r .run_id)
check "consensus runs default to diff" '"confirmation_scope": "diff"' "$OUT"
check "the snapshot copy is stored by hash" "$T/p14/review-run/snapshots/$H1.md" "$(print -r -- "$OUT" | jq -r .snapshot_copy)"
fillsk() { sed -E 's/\{\{[A-Z_]+\}\}/x/g'; }
mkdir -p $T/p14/prompts $T/p14/review-run/c1
for l in claude muse grok; do print -r -- "$OUT" | jq -r ".lanes[\"$l\"].prompt_skeleton" | fillsk > $T/p14/prompts/$l-c1.md; done
for l in claude muse grok; do rt assign_task "{\"run_id\":\"$DID\",\"lane\":\"$l\",\"prompt_file\":\"/tmp/rt-v19/p14/prompts/$l-c1.md\"}" >/dev/null; print "x\nVERDICT: FIX-FIRST (1 must-fix)" > $T/p14/review-run/c1/$l-a1.md; rt record_result "{\"run_id\":\"$DID\",\"lane\":\"$l\"}" >/dev/null; done
DL() { rt ledger_add "$(jq -nc --arg r $DID --arg s "$1" --arg d "$2" --arg l "$3" --argjson x "${4:-{\}}" '{run_id:$r,severity:$s,description:$d,lane:$l} + $x')"; }
check "scope is refused in cycle 1 (the blind full review)" 'is the blind full review' "$(DL MAJOR "a" muse '{"scope":"in_diff"}')"
DL MAJOR "backfill has no batch size" muse '{"repro":"plan:5"}' >/dev/null   # F-001
DL MAJOR "reads switch before backfill ends" grok '{"repro":"plan:6"}' >/dev/null  # F-002
rt apply_consensus "{\"run_id\":\"$DID\"}" >/dev/null
print "# plan\n## Steps\n1. add the table\n2. backfill rows in batches of 500\n3. wait for the backfill, then switch reads\n" > $T/p14/plan.md
H2=$(sha $T/p14/plan.md)
check "gate_status refuses a new gated revision without artifact_path" 'pass artifact_path (the plan file) with the new snapshot' "$(rt gate_status "{\"run_id\":\"$DID\",\"snapshot\":\"$H2\"}")"
rt gate_status "{\"run_id\":\"$DID\",\"snapshot\":\"$H2\",\"artifact_path\":\"/tmp/rt-v19/p14/plan.md\"}" >/dev/null
for f in F-001 F-002; do rt adjudicate "{\"run_id\":\"$DID\",\"finding_id\":\"$f\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":1,\"note\":\"fixed\"}" >/dev/null; done
rt attest "{\"run_id\":\"$DID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"batches\"},{\"finding_id\":\"F-002\",\"stance\":\"FIXED\",\"evidence\":\"waits\"}]}" >/dev/null
check "cycle 1 new must-fixes hold for a confirmation cycle (unchanged)" 'cycle 1 adopted 2 new CRITICAL/MAJOR (F-001, F-002)' "$(rt gate_status "{\"run_id\":\"$DID\"}")"
check "next_action asks for the plan file with the snapshot" 'artifact_path = the plan file' "$(rt next_action "{\"run_id\":\"$DID\"}")"
check "next_cycle refuses a snapshot without artifact_path" 'pass artifact_path (the plan file) with snapshot' "$(rt next_cycle "{\"run_id\":\"$DID\",\"snapshot\":\"$H2\"}")"
check "…and a file that does not match (the run stays in cycle 1)" 'hashes to' "$(rt next_cycle "{\"run_id\":\"$DID\",\"snapshot\":\"$H1\",\"artifact_path\":\"/tmp/rt-v19/p14/plan.md\"}")"
OUT=$(rt next_cycle "{\"run_id\":\"$DID\",\"snapshot\":\"$H2\",\"artifact_path\":\"/tmp/rt-v19/p14/plan.md\"}")
CMD=$(print -r -- "$OUT" | jq -r .plan_diff_cmd)
check "cycle 2 reviews the diff from what cycle 1 reviewed to this revision" "diff -u '$T/p14/review-run/snapshots/$H1.md' '$T/p14/review-run/snapshots/$H2.md'" "$CMD"
SK=$(print -r -- "$OUT" | jq -r '.prompt_skeletons.muse')
check "the cycle-2 discover skeleton carries the scope section" '## Scope of this cycle: the changes' "$SK"
mkdir -p $T/p14/review-run/c2
check "a discover prompt without this cycle's scope is refused (require_skeleton)" "missing this cycle's diff scope" "$(rt assign_task "{\"run_id\":\"$DID\",\"lane\":\"muse\",\"prompt_file\":\"/tmp/rt-v19/p14/prompts/muse-c1.md\"}")"
for l in claude muse grok; do print -r -- "$OUT" | jq -r ".prompt_skeletons[\"$l\"]" | fillsk > $T/p14/prompts/$l-c2.md; done
check "the scoped skeleton is accepted; assign_task returns the diff command" "$CMD" "$(rt assign_task "{\"run_id\":\"$DID\",\"lane\":\"muse\",\"prompt_file\":\"/tmp/rt-v19/p14/prompts/muse-c2.md\"}" | jq -r .plan_diff_cmd)"
for l in claude grok; do rt assign_task "{\"run_id\":\"$DID\",\"lane\":\"$l\",\"prompt_file\":\"/tmp/rt-v19/p14/prompts/$l-c2.md\"}" >/dev/null; done
for l in claude muse grok; do print "x\nVERDICT: FIX-FIRST (1 must-fix)" > $T/p14/review-run/c2/$l-a1.md; rt record_result "{\"run_id\":\"$DID\",\"lane\":\"$l\"}" >/dev/null; done
check "cycle 2: a new finding needs scope" 'pass scope — in_diff' "$(DL MAJOR "b" muse)"
DL MAJOR "step 1 table has no index [OUTSIDE-DIFF]" grok '{"repro":"plan:3","scope":"outside_diff"}' >/dev/null   # F-003
rt apply_consensus "{\"run_id\":\"$DID\"}" >/dev/null
print "# plan\n## Steps\n1. add the table with an index on user_id\n2. backfill rows in batches of 500\n3. wait for the backfill, then switch reads\n" > $T/p14/plan.md
H3=$(sha $T/p14/plan.md)
rt gate_status "{\"run_id\":\"$DID\",\"snapshot\":\"$H3\",\"artifact_path\":\"/tmp/rt-v19/p14/plan.md\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$DID\",\"finding_id\":\"F-003\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":2,\"note\":\"index added\"}" >/dev/null
OUT=$(rt gate_status "{\"run_id\":\"$DID\"}")
check "an outside-diff MAJOR not yet attested FIXED still holds" 'cycle 2 adopted 1 new CRITICAL/MAJOR (F-003)' "$OUT"
rt attest "{\"run_id\":\"$DID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-003\",\"stance\":\"FIXED\",\"evidence\":\"plan:3 indexes user_id\"}]}" >/dev/null
OUT=$(rt gate_status "{\"run_id\":\"$DID\"}")
check "fixed and attested FIXED: the gate is OPEN" '"gate": "OPEN"' "$OUT"
check "…with it under late_findings" '[{"id":"F-003","severity":"MAJOR","title":"step 1 table has no index [OUTSIDE-DIFF]"}]' "$(print -r -- "$OUT" | jq -c .late_findings)"
DL MAJOR "batch size 500 overflows the lock timeout" muse '{"repro":"plan:4","scope":"in_diff"}' >/dev/null      # F-004
DL CRITICAL "step 2 deletes the source rows [OUTSIDE-DIFF]" grok '{"repro":"plan:4","scope":"outside_diff"}' >/dev/null  # F-005
rt apply_consensus "{\"run_id\":\"$DID\"}" >/dev/null
for f in F-004 F-005; do rt adjudicate "{\"run_id\":\"$DID\",\"finding_id\":\"$f\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":2,\"note\":\"fixed\"}" >/dev/null; done
rt attest "{\"run_id\":\"$DID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-004\",\"stance\":\"FIXED\",\"evidence\":\"e\"},{\"finding_id\":\"F-005\",\"stance\":\"FIXED\",\"evidence\":\"e\"}]}" >/dev/null
OUT=$(rt gate_status "{\"run_id\":\"$DID\"}")
check "an in-diff MAJOR and an outside-diff CRITICAL still hold, fixed and attested" 'cycle 2 adopted 2 new CRITICAL/MAJOR (F-004, F-005)' "$OUT"
OUT=$(rt next_cycle "{\"run_id\":\"$DID\"}")
check "convergence counts only cycle-1 and in-diff must-fixes (1 in-diff vs 2): no propose switch" '"strategy": "review"' "$OUT"
check "…the outside-diff ones are reported apart" '{"cycle":2,"new_must_fix_findings":1,"outside_diff_must_fix":2}' "$(print -r -- "$OUT" | jq -c '.convergence[1] | {cycle,new_must_fix_findings,outside_diff_must_fix}')"
check "next_cycle without a snapshot diffs against the revision gate_status recorded" "{\"from\":\"$H2\",\"to\":\"$H3\"}" "$(print -r -- "$OUT" | jq -c .plan_diff)"
for l in claude muse grok; do print -r -- "$OUT" | jq -r ".prompt_skeletons[\"$l\"]" | fillsk > $T/p14/prompts/$l-c3.md; done
DL MAJOR "step 3 has no rollback [OUTSIDE-DIFF]" grok '{"repro":"plan:5","scope":"outside_diff"}' >/dev/null   # F-006
rt apply_consensus "{\"run_id\":\"$DID\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$DID\",\"finding_id\":\"F-006\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":3,\"note\":\"rollback added\"}" >/dev/null
rt attest "{\"run_id\":\"$DID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-006\",\"stance\":\"FIXED\",\"evidence\":\"e\"}]}" >/dev/null
check "late findings persist for the whole run (cycle 2's F-003 with cycle 3's F-006)" '["F-003","F-006"]' "$(rt gate_status "{\"run_id\":\"$DID\"}" | jq -c '[.late_findings[].id]')"
mkdir -p $T/p14/review-run/c3
for l in claude muse grok; do rt assign_task "{\"run_id\":\"$DID\",\"lane\":\"$l\",\"prompt_file\":\"/tmp/rt-v19/p14/prompts/$l-c3.md\"}" >/dev/null; print "clean\nVERDICT: SHIP" > $T/p14/review-run/c3/$l-a1.md; rt record_result "{\"run_id\":\"$DID\",\"lane\":\"$l\"}" >/dev/null; done
OUT=$(rt gate_status "{\"run_id\":\"$DID\"}")
check "cycle 3 lanes returned: the gate is OPEN" '"gate": "OPEN"' "$OUT"
check "next_action's close reason lists every late finding of the run" 'late findings (outside the reviewed diff, fixed and attested FIXED): F-003 MAJOR step 1 table has no index [OUTSIDE-DIFF]; F-006 MAJOR step 3 has no rollback' "$(rt next_action "{\"run_id\":\"$DID\"}" | jq -r '.now[0].args.reason')"
OUT=$(rt close_run "{\"run_id\":\"$DID\",\"reason\":\"test\"}")
check "gate_at_close keeps this cycle's new must-fixes and every late finding" '{"gate":"OPEN","new_must_fix_this_cycle":["F-006"],"late_findings":["F-003","F-006"]}' "$(print -r -- "$OUT" | jq -c '.gate_at_close | {gate,new_must_fix_this_cycle,late_findings:[.late_findings[].id]}')"

print "== diff runs: duplicates keep the strictest scope, re-reports reopen fixes, the propose cycle diffs its fixes =="
mkdir -p $T/p17
print "# plan\n1. a\n2. b\n3. c\n" > $T/p17/plan.md; G1=$(sha $T/p17/plan.md)
XID=$(rt create_run "$(jq -nc --arg h $G1 '{name:"dups",lanes:[{lane:"claude",role:"verify"},{lane:"muse",role:"discover"},{lane:"grok",role:"discover"}],base_dir:"/tmp/rt-v19/p17",cycle_cap:4,snapshot:$h,artifact_path:"/tmp/rt-v19/p17/plan.md"}')" | jq -r .run_id)
XL() { rt ledger_add "$(jq -nc --arg r $XID --arg s "$1" --arg d "$2" --arg l "$3" --argjson x "${4:-{\}}" '{run_id:$r,severity:$s,description:$d,lane:$l} + $x')"; }
XG() { rt gate_status "{\"run_id\":\"$XID\"}"; }
XL MAJOR "step 1 has no owner" muse '{"repro":"plan:2"}' >/dev/null    # F-001
rt apply_consensus "{\"run_id\":\"$XID\"}" >/dev/null
print "# plan\n1. a (owner: ops)\n2. b\n3. c\n" > $T/p17/plan.md; G2=$(sha $T/p17/plan.md)
rt gate_status "{\"run_id\":\"$XID\",\"snapshot\":\"$G2\",\"artifact_path\":\"/tmp/rt-v19/p17/plan.md\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$XID\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":1,\"note\":\"owner added\"}" >/dev/null
rt attest "{\"run_id\":\"$XID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"plan:2\"}]}" >/dev/null
rt next_cycle "{\"run_id\":\"$XID\",\"snapshot\":\"$G2\",\"artifact_path\":\"/tmp/rt-v19/p17/plan.md\",\"force\":true}" >/dev/null
# link_duplicate: one MAJOR reported outside the diff by grok and inside it by muse
XL MAJOR "step 3 has no timeout" grok '{"repro":"plan:4","scope":"outside_diff"}' >/dev/null   # F-002
XL MAJOR "the owner step leaves step 3 without a timeout" muse '{"repro":"plan:2","scope":"in_diff"}' >/dev/null   # F-003
rt apply_consensus "{\"run_id\":\"$XID\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$XID\",\"finding_id\":\"F-002\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":2,\"note\":\"timeout\"}" >/dev/null
rt attest "{\"run_id\":\"$XID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-002\",\"stance\":\"FIXED\",\"evidence\":\"plan:4\"}]}" >/dev/null
rt link_duplicate "{\"run_id\":\"$XID\",\"finding_id\":\"F-003\",\"duplicate_of\":\"F-002\",\"force\":true}" >/dev/null
OUT=$(XG)
check "link_duplicate: an in-diff report merged into an outside-diff original keeps the confirmation hold" 'cycle 2 adopted 1 new CRITICAL/MAJOR (F-002)' "$OUT"
check "…and a report from the fix's own cycle does not reopen it" 'false' "$(print -r -- "$OUT" | jq -c '[.unresolved_must_fix[] | test("F-002")] | any')"
# ledger_add duplicate_of: the same through a re-report
XL MAJOR "step 2 has no retry" grok '{"repro":"plan:3","scope":"outside_diff"}' >/dev/null   # F-004
rt apply_consensus "{\"run_id\":\"$XID\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$XID\",\"finding_id\":\"F-004\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":2,\"note\":\"retry\"}" >/dev/null
rt attest "{\"run_id\":\"$XID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-004\",\"stance\":\"FIXED\",\"evidence\":\"plan:3\"}]}" >/dev/null
check "duplicate_of in a diff-scoped cycle needs scope" 'pass scope' "$(rt ledger_add "{\"run_id\":\"$XID\",\"severity\":\"MAJOR\",\"description\":\"no retry in step 2\",\"lane\":\"muse\",\"duplicate_of\":\"F-004\"}")"
rt ledger_add "{\"run_id\":\"$XID\",\"severity\":\"MAJOR\",\"description\":\"no retry in step 2, caused by the owner change\",\"lane\":\"muse\",\"duplicate_of\":\"F-004\",\"scope\":\"in_diff\"}" >/dev/null
OUT=$(XG)
check "ledger_add duplicate_of: an in-diff re-report keeps the confirmation hold" 'cycle 2 adopted 2 new CRITICAL/MAJOR (F-002, F-004)' "$OUT"
# a re-report in a later cycle than the fix reopens it, through either path
OUT=$(rt ledger_add "{\"run_id\":\"$XID\",\"severity\":\"MAJOR\",\"description\":\"step 1 still has no owner\",\"lane\":\"grok\",\"duplicate_of\":\"F-001\",\"scope\":\"in_diff\"}")
check "ledger_add duplicate_of into a finding fixed in an earlier cycle reopens it" 'reopened F-001' "$OUT"
OUT=$(XG)
check "…the gate holds it until a new fix lands" 'F-001(adopted, fix not landed)' "$OUT"
rt adjudicate "{\"run_id\":\"$XID\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":2,\"note\":\"owner really added\"}" >/dev/null
check "…the earlier FIXED attestation does not count for the new fix" 'F-001(fixed c2, no FIXED attestation yet)' "$(XG)"
rt attest "{\"run_id\":\"$XID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"plan:2 owner\"}]}" >/dev/null
check "…and the reopened in-diff finding holds for confirmation like a new one" 'cycle 2 adopted 3 new CRITICAL/MAJOR (F-001, F-002, F-004)' "$(XG)"
# the propose strategy applies its fixes before the narrow review: the cycle's diff must include them
print "# plan\n1. a (owner: ops)\n2. b with retry\n3. c with timeout\n" > $T/p17/plan.md; G3=$(sha $T/p17/plan.md)
OUT=$(rt next_cycle "{\"run_id\":\"$XID\",\"snapshot\":\"$G3\",\"artifact_path\":\"/tmp/rt-v19/p17/plan.md\",\"force\":true}")
check "cycle 3 runs the propose strategy (in-diff must-fixes did not fall)" '"strategy": "propose"' "$OUT"
DISC=$(print -r -- "$OUT" | jq -r '[.prompt_skeletons | keys[] | select(. != "claude")][0]')
print "# plan\n1. a (owner: ops)\n2. b with retry and backoff\n3. c with timeout\n" > $T/p17/plan.md; G4=$(sha $T/p17/plan.md)
OUT=$(rt gate_status "{\"run_id\":\"$XID\",\"snapshot\":\"$G4\",\"artifact_path\":\"/tmp/rt-v19/p17/plan.md\"}")
check "a revision gated before any review lane is dispatched becomes the cycle's diff target (the applied proposals)" "$T/p17/review-run/snapshots/$G4.md" "$(print -r -- "$OUT" | jq -r .plan_diff_cmd)"
print "p" > $T/p17/$DISC-c3.md
check "the discover lane gets that diff" "$G4.md" "$(rt assign_task "{\"run_id\":\"$XID\",\"lane\":\"$DISC\",\"prompt_file\":\"/tmp/rt-v19/p17/$DISC-c3.md\"}" | jq -r .plan_diff_cmd)"
print "# plan\n1. a (owner: ops)\n2. b with retry and backoff\n3. c with a 30s timeout\n" > $T/p17/plan.md; G5=$(sha $T/p17/plan.md)
OUT=$(rt gate_status "{\"run_id\":\"$XID\",\"snapshot\":\"$G5\",\"artifact_path\":\"/tmp/rt-v19/p17/plan.md\"}")
check "once a lane is dispatched, a later gated revision leaves the reviewed diff alone" "$G4.md" "$(rt status "{\"run_id\":\"$XID\"}" | jq -r .plan_diff_cmd)"
check "…and gate_status reports no new diff command" 'null' "$(print -r -- "$OUT" | jq -r .plan_diff_cmd)"

print "== a propose cycle driven only by next_action: the post-proposal snapshot comes before any review =="
mkdir -p $T/pdrive
print "# plan\n1. a\n2. b\n3. c\n" > $T/pdrive/plan.md; P1=$(sha $T/pdrive/plan.md)
QID=$(rt create_run "$(jq -nc --arg h $P1 '{name:"pdrive",lanes:[{lane:"claude",role:"verify"},{lane:"muse",role:"discover"},{lane:"grok",role:"discover"}],base_dir:"/tmp/rt-v19/pdrive",cycle_cap:5,snapshot:$h,artifact_path:"/tmp/rt-v19/pdrive/plan.md"}')" | jq -r .run_id)
QL() { rt ledger_add "$(jq -nc --arg r $QID --arg d "$1" --arg l "$2" --argjson x "${3:-{\}}" '{run_id:$r,severity:"MAJOR",description:$d,lane:$l,repro:"r"} + $x')" >/dev/null; }
QL "c1 muse" muse; QL "c1 grok" grok                                   # F-001, F-002
rt apply_consensus "{\"run_id\":\"$QID\"}" >/dev/null
print "# plan\n1. a!\n2. b!\n3. c\n" > $T/pdrive/plan.md; P2=$(sha $T/pdrive/plan.md)
rt gate_status "{\"run_id\":\"$QID\",\"snapshot\":\"$P2\",\"artifact_path\":\"/tmp/rt-v19/pdrive/plan.md\"}" >/dev/null
for f in F-001 F-002; do rt adjudicate "{\"run_id\":\"$QID\",\"finding_id\":\"$f\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":1,\"note\":\"fixed\"}" >/dev/null; done
rt attest "{\"run_id\":\"$QID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"e\"},{\"finding_id\":\"F-002\",\"stance\":\"FIXED\",\"evidence\":\"e\"}]}" >/dev/null
rt next_cycle "{\"run_id\":\"$QID\",\"snapshot\":\"$P2\",\"artifact_path\":\"/tmp/rt-v19/pdrive/plan.md\",\"force\":true}" >/dev/null
QL "c2 muse" muse '{"scope":"in_diff"}'; QL "c2 grok" grok '{"scope":"in_diff"}'      # F-003, F-004: 2 in-diff >= 2: propose
rt apply_consensus "{\"run_id\":\"$QID\"}" >/dev/null
OUT=$(rt next_cycle "{\"run_id\":\"$QID\",\"snapshot\":\"$P2\",\"artifact_path\":\"/tmp/rt-v19/pdrive/plan.md\",\"force\":true}")
check "cycle 3 runs the propose strategy" '"strategy": "propose"' "$OUT"
QN() { rt next_action "{\"run_id\":\"$QID\"}"; }
# 1. next_action asks for a proposal per open must-fix
OUT=$(QN)
checkeq "next_action: propose phase, a proposal for each open must-fix" '["propose",["F-003","F-004"]]' "$(print -r -- "$OUT" | jq -c '[.phase,[.now[]|select(.args.kind=="propose")|.args.finding_ids[]]]')"
print propose > $T/pdrive/pp.md
print -r -- "$OUT" | jq -c '.now[] | select(.args.kind=="propose") | .args' | while read -r a; do
  PT=$(rt assign_task "$(print -r -- "$a" | jq -c '. + {prompt_file:"/tmp/rt-v19/pdrive/pp.md"}')")
  print "patch" > $(print -r -- "$PT" | jq -r .output_file)
done
# 2. record each proposal exactly as next_action's waiting list says
QN | jq -c '.waiting[].then.args' | while read -r a; do rt record_result "$a" >/dev/null; done
OUT=$(QN)
checkeq "proposals in: next_action says apply each, then adjudicate cycle_fixed=3" '[3,3]' "$(print -r -- "$OUT" | jq -c '[.now[].then.args.cycle_fixed]')"
print "# plan\n1. a!\n2. b! (retry)\n3. c (timeout)\n" > $T/pdrive/plan.md; P3=$(sha $T/pdrive/plan.md)      # the orchestrator applies the proposals
print -r -- "$OUT" | jq -c '.now[].then.args' | while read -r a; do rt adjudicate "$a" >/dev/null; done
# 3. every proposal is applied: next_action must ask for the post-proposal snapshot, hash-checked, before attest or review
OUT=$(QN)
checkeq "applied: the next step is gate_status with artifact_path (no attest, no review lane yet)" '["gate_status","/tmp/rt-v19/pdrive/plan.md"]' "$(print -r -- "$OUT" | jq -c '[.now[0].tool, .now[0].args.artifact_path]')"
OUT2=$(rt assign_task "{\"run_id\":\"$QID\",\"lane\":\"muse\",\"prompt_file\":\"/tmp/rt-v19/pdrive/pp.md\"}")
check "a review lane cannot be assigned before that snapshot" 'record that revision first' "$OUT2"
check "a snapshot that is not the file's hash is refused" 'hashes to' "$(rt gate_status "{\"run_id\":\"$QID\",\"snapshot\":\"$P2\",\"artifact_path\":\"/tmp/rt-v19/pdrive/plan.md\"}")"
# 4. record the post-proposal snapshot, with the args next_action gave
GA=$(print -r -- "$OUT" | jq -c '.now[0].args + {snapshot:"'$P3'"}')
OUT=$(rt gate_status "$GA")
check "the recorded snapshot moves the discover diff to old revision -> post-proposal revision" "$T/pdrive/review-run/snapshots/$P2.md" "$(print -r -- "$OUT" | jq -r .plan_diff_cmd)"
# 5. now the proposals are attested (not before), then the review
OUT=$(QN)
checkeq "next: attest the applied proposals by a lane that did not propose them" '["assign_task","attest"]' "$(print -r -- "$OUT" | jq -c '[.now[0].tool,.now[0].args.kind]')"
AL=$(print -r -- "$OUT" | jq -r '.now[0].args.lane')
rt attest "$(jq -nc --arg r $QID --arg l "$AL" '{run_id:$r,lane:$l,attestations:[{finding_id:"F-003",stance:"FIXED",evidence:"e"},{finding_id:"F-004",stance:"FIXED",evidence:"e"}]}')" >/dev/null
OUT=$(QN)
checkeq "attested: the narrow review is next (verify + one discover)" '["claude","muse"]' "$(print -r -- "$OUT" | jq -c '[.now[]|select(.tool=="assign_task")|.args.lane]')"
print x > $T/pdrive/muse.md

print "== effective scope: one rule for the hold, late findings and convergence, over every composition =="
mkdir -p $T/p18
print "# plan\n1. a\n2. b\n3. c\n" > $T/p18/plan.md; K1=$(sha $T/p18/plan.md)
YID=$(rt create_run "$(jq -nc --arg h $K1 '{name:"scopes",lanes:[{lane:"claude",role:"verify"},{lane:"muse",role:"discover"},{lane:"grok",role:"discover"},{lane:"codex",role:"discover"}],base_dir:"/tmp/rt-v19/p18",cycle_cap:4,snapshot:$h,artifact_path:"/tmp/rt-v19/p18/plan.md"}')" | jq -r .run_id)
YL() { rt ledger_add "$(jq -nc --arg r $YID --arg s "$1" --arg d "$2" --arg l "$3" --argjson x "${4:-{\}}" '{run_id:$r,severity:$s,description:$d,lane:$l} + $x')" | jq -r '.id // .finding_id // .error // .'; }
YDUP() { rt ledger_add "$(jq -nc --arg r $YID --arg o "$1" --arg l "$2" --arg sc "$3" '{run_id:$r,severity:"MAJOR",description:"re-report",lane:$l,duplicate_of:$o,scope:$sc}')" >/dev/null; }
YLINK() { rt link_duplicate "{\"run_id\":\"$YID\",\"finding_id\":\"$1\",\"duplicate_of\":\"$2\",\"force\":true}" >/dev/null; }
YL MAJOR "c1 one" muse '{"repro":"plan:2"}' >/dev/null     # F-001 (cycle 1, no scope)
YL MAJOR "c1 two" muse '{"repro":"plan:3"}' >/dev/null     # F-002 (cycle 1, no scope)
rt apply_consensus "{\"run_id\":\"$YID\"}" >/dev/null
print "# plan\n1. a!\n2. b!\n3. c\n" > $T/p18/plan.md; K2=$(sha $T/p18/plan.md)
rt gate_status "{\"run_id\":\"$YID\",\"snapshot\":\"$K2\",\"artifact_path\":\"/tmp/rt-v19/p18/plan.md\"}" >/dev/null
for f in F-001 F-002; do rt adjudicate "{\"run_id\":\"$YID\",\"finding_id\":\"$f\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":1,\"note\":\"fixed\"}" >/dev/null; done
rt attest "{\"run_id\":\"$YID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"e\"},{\"finding_id\":\"F-002\",\"stance\":\"FIXED\",\"evidence\":\"e\"}]}" >/dev/null
rt next_cycle "{\"run_id\":\"$YID\",\"snapshot\":\"$K2\",\"artifact_path\":\"/tmp/rt-v19/p18/plan.md\",\"force\":true}" >/dev/null
# cycle 2, one row per composition (every finding MAJOR; roots fixed in cycle 2 and attested FIXED below)
YL MAJOR "A: outside, alone" grok '{"repro":"r","scope":"outside_diff"}' >/dev/null                   # F-003 -> late
YL MAJOR "B: outside + in-diff duplicate_of" grok '{"repro":"r","scope":"outside_diff"}' >/dev/null    # F-004 -> holds
YDUP F-004 muse in_diff
YL MAJOR "C: outside + outside duplicate_of" grok '{"repro":"r","scope":"outside_diff"}' >/dev/null   # F-005 -> late
YDUP F-005 muse outside_diff
YL MAJOR "D: outside + in-diff report linked" grok '{"repro":"r","scope":"outside_diff"}' >/dev/null   # F-006 -> holds
YL MAJOR "D: the in-diff report" muse '{"repro":"r","scope":"in_diff"}' >/dev/null                   # F-007 -> into F-006
YL MAJOR "E: outside + outside report linked" grok '{"repro":"r","scope":"outside_diff"}' >/dev/null  # F-008 -> late
YL MAJOR "E: the outside report" muse '{"repro":"r","scope":"outside_diff"}' >/dev/null              # F-009 -> into F-008
YL MAJOR "F: outside root" grok '{"repro":"r","scope":"outside_diff"}' >/dev/null                    # F-010 -> holds
YL MAJOR "F: outside report with an in-diff re-report, then linked" muse '{"repro":"r","scope":"outside_diff"}' >/dev/null   # F-011
YL MAJOR "G: outside root" grok '{"repro":"r","scope":"outside_diff"}' >/dev/null                    # F-012 -> holds
YL MAJOR "G: outside report linked, then re-reported in-diff" muse '{"repro":"r","scope":"outside_diff"}' >/dev/null        # F-013
rt apply_consensus "{\"run_id\":\"$YID\"}" >/dev/null
YLINK F-007 F-006; YLINK F-009 F-008
YDUP F-011 codex in_diff; YLINK F-011 F-010      # duplicate_of first, then link
YLINK F-013 F-012; YDUP F-013 codex in_diff      # link first, then duplicate_of on the merged report
YDUP F-001 codex outside_diff                    # H: a cycle-1 finding reopened by an outside-diff re-report -> holds (no scope of its own)
YL MAJOR "I: outside report of a fixed cycle-1 finding" codex '{"repro":"r","scope":"outside_diff"}' >/dev/null   # F-014 -> into F-002
YLINK F-014 F-002                                # I: reopened by a linked outside-diff report -> holds
for f in F-001 F-002 F-003 F-004 F-005 F-006 F-008 F-010 F-012; do rt adjudicate "{\"run_id\":\"$YID\",\"finding_id\":\"$f\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":2,\"note\":\"fixed\"}" >/dev/null; done
rt attest "$(jq -nc --arg r $YID '{run_id:$r,lane:"claude",attestations:[("F-001","F-002","F-003","F-004","F-005","F-006","F-008","F-010","F-012") | {finding_id:.,stance:"FIXED",evidence:"e"}]}')" >/dev/null
OUT=$(rt gate_status "{\"run_id\":\"$YID\"}")
check "late findings: only rows whose every report is outside the diff (A, C, E)" '["F-003","F-005","F-008"]' "$(print -r -- "$OUT" | jq -c '[.late_findings[].id]')"
check "the confirmation hold: every other row (B, D, F, G; H and I reopened with no scope of their own)" 'cycle 2 adopted 6 new CRITICAL/MAJOR (F-001, F-002, F-004, F-006, F-010, F-012)' "$OUT"
OUT=$(rt next_cycle "{\"run_id\":\"$YID\",\"force\":true}")
check "convergence counts distinct defects with the same rule: 6 in-diff (B, D, F, G, H, I), 3 outside (A, C, E)" '{"cycle":2,"new_must_fix_findings":6,"outside_diff_must_fix":3}' "$(print -r -- "$OUT" | jq -c '.convergence[1] | {cycle,new_must_fix_findings,outside_diff_must_fix}')"
# finding 4's case on its own: one prior must-fix, one current outside-diff finding re-reported in-diff -> 1, propose
mkdir -p $T/p19
print "# plan\n1. a\n" > $T/p19/plan.md; M1=$(sha $T/p19/plan.md)
ZID=$(rt create_run "$(jq -nc --arg h $M1 '{name:"conv",lanes:[{lane:"claude",role:"verify"},{lane:"muse",role:"discover"},{lane:"grok",role:"discover"}],base_dir:"/tmp/rt-v19/p19",cycle_cap:4,snapshot:$h,artifact_path:"/tmp/rt-v19/p19/plan.md"}')" | jq -r .run_id)
rt ledger_add "{\"run_id\":\"$ZID\",\"severity\":\"MAJOR\",\"description\":\"p\",\"lane\":\"muse\",\"repro\":\"r\"}" >/dev/null
print "# plan\n1. a!\n" > $T/p19/plan.md; M2=$(sha $T/p19/plan.md)
rt next_cycle "{\"run_id\":\"$ZID\",\"snapshot\":\"$M2\",\"artifact_path\":\"/tmp/rt-v19/p19/plan.md\",\"force\":true}" >/dev/null
rt ledger_add "{\"run_id\":\"$ZID\",\"severity\":\"MAJOR\",\"description\":\"q\",\"lane\":\"grok\",\"repro\":\"r\",\"scope\":\"outside_diff\"}" >/dev/null
rt ledger_add "{\"run_id\":\"$ZID\",\"severity\":\"MAJOR\",\"description\":\"q again\",\"lane\":\"muse\",\"duplicate_of\":\"F-002\",\"scope\":\"in_diff\"}" >/dev/null
OUT=$(rt next_cycle "{\"run_id\":\"$ZID\",\"force\":true}")
check "an outside-diff finding re-reported in-diff counts as in-diff: exactly 1, none outside" '{"new_must_fix_findings":1,"outside_diff_must_fix":null}' "$(print -r -- "$OUT" | jq -c '.convergence[1] | {new_must_fix_findings,outside_diff_must_fix}')"

print "== effective scope and severity over later reports: cycle 2's compositions are the rows above; here fixes reported again, and the highest severity any report gave (one run) =="
# One run, cycle 2 then cycle 3. Cycle 2: F-001/F-002 outside-diff MAJORs (re-reported in cycle 3 below); the severity cases:
# a CRITICAL report of an outside-diff MAJOR holds for confirmation (F-003: duplicate_of path, F-004/F-005: link path,
# F-006/F-007: the CRITICAL entry merged into the MAJOR one). Cycle 3: an outside-diff re-report of F-001 keeps it a late finding;
# an in-diff re-report of F-002 makes it hold and count as in-diff (the regression: the count read only the first scope).
mkdir -p $T/p24
print "# plan\n1. a\n2. b\n3. c\n" > $T/p24/plan.md; W1=$(sha $T/p24/plan.md)
WID=$(rt create_run "$(jq -nc --arg h $W1 '{name:"reopen",lanes:[{lane:"claude",role:"verify"},{lane:"muse",role:"discover"},{lane:"grok",role:"discover"}],base_dir:"/tmp/rt-v19/p24",cycle_cap:5,snapshot:$h,artifact_path:"/tmp/rt-v19/p24/plan.md"}')" | jq -r .run_id)
WSNAP() { print "# plan\n1. a$1\n2. b\n3. c\n" > $T/p24/plan.md; WK=$(sha $T/p24/plan.md); }
WNEXT() { rt next_cycle "{\"run_id\":\"$WID\",\"snapshot\":\"$WK\",\"artifact_path\":\"/tmp/rt-v19/p24/plan.md\",\"force\":true}"; }
WA() { rt ledger_add "$(jq -nc --arg r $WID --arg s "$1" --arg d "$2" --arg l "$3" '{run_id:$r,severity:$s,description:$d,lane:$l,repro:"r",scope:"outside_diff"}')" >/dev/null; }
WDUP() { rt ledger_add "$(jq -nc --arg r $WID --arg s "$1" --arg o "$2" --arg sc "$3" '{run_id:$r,severity:$s,description:"re-report",lane:"grok",duplicate_of:$o,scope:$sc}')" >/dev/null; }
WFIX() { local c=$1; shift; for f in "$@"; do rt adjudicate "{\"run_id\":\"$WID\",\"finding_id\":\"$f\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":$c,\"note\":\"fixed\"}" >/dev/null; done
  rt attest "$(jq -nc --arg r $WID '{run_id:$r,lane:"claude",attestations:($ARGS.positional | map({finding_id:.,stance:"FIXED",evidence:"e"}))}' --args "$@")" >/dev/null; }
WSNAP '!'; WNEXT >/dev/null
WA MAJOR "outside one" muse; WA MAJOR "outside two" muse                      # F-001, F-002
WA MAJOR "severity via duplicate_of" muse; WDUP CRITICAL F-003 outside_diff     # F-003
WA MAJOR "severity via link: the MAJOR root" muse; WA CRITICAL "severity via link: the CRITICAL report" grok   # F-004, F-005
WA CRITICAL "merged the other way: the CRITICAL entry" muse; WA MAJOR "merged the other way: the MAJOR entry" grok   # F-006, F-007
rt apply_consensus "{\"run_id\":\"$WID\"}" >/dev/null
rt link_duplicate "{\"run_id\":\"$WID\",\"finding_id\":\"F-005\",\"duplicate_of\":\"F-004\",\"force\":true}" >/dev/null
rt link_duplicate "{\"run_id\":\"$WID\",\"finding_id\":\"F-006\",\"duplicate_of\":\"F-007\",\"force\":true}" >/dev/null
WFIX 2 F-001 F-002 F-003 F-004 F-007
OUT=$(rt gate_status "{\"run_id\":\"$WID\"}")
checkeq "cycle 2: only the all-MAJOR outside-diff fixes are late findings (a CRITICAL report of one makes it hold)" '["F-001","F-002"]' "$(print -r -- "$OUT" | jq -c '[.late_findings[].id]')"
checkeq "…the others wait for a confirming review: the root of every CRITICAL-reported defect" '["F-003","F-004","F-007"]' "$(print -r -- "$OUT" | jq -c .unconfirmed_must_fix)"
checkeq "…the stored severities are untouched (the view takes the highest)" '[{"id":"F-006","severity":"CRITICAL","merged_into":"F-007"},{"id":"F-007","severity":"MAJOR","merged_into":null}]' "$(rt get_run "{\"run_id\":\"$WID\"}" | jq -c '.findings | map(select(.id=="F-006" or .id=="F-007") | {id,severity,merged_into})')"
WSNAP '!!'
checkeq "cycle 2's convergence entry: 0 in-diff, the 5 outside-diff defects (F-001, F-002, F-003, F-004, F-007; a CRITICAL report of an outside-diff MAJOR is still outside)" '{"n":0,"o":5}' "$(WNEXT | jq -c '.convergence[-1] | {n:.new_must_fix_findings,o:(.outside_diff_must_fix // 0)}')"
WDUP MAJOR F-001 outside_diff
WDUP MAJOR F-002 in_diff
WFIX 3 F-001 F-002
mkdir -p $T/p24/p $T/p24/review-run/c3
for l in claude muse grok; do print x > $T/p24/p/$l.md; rt assign_task "{\"run_id\":\"$WID\",\"lane\":\"$l\",\"prompt_file\":\"/tmp/rt-v19/p24/p/$l.md\"}" >/dev/null; print "ok\nVERDICT: SHIP" > $T/p24/review-run/c3/$l-a1.md; rt record_result "{\"run_id\":\"$WID\",\"lane\":\"$l\"}" >/dev/null; done
OUT=$(rt gate_status "{\"run_id\":\"$WID\"}")
checkeq "cycle 3: the outside-diff finding reopened by an outside-diff re-report is a late finding again; the one reopened in-diff holds" '["HELD",["F-001"]]' "$(print -r -- "$OUT" | jq -c '[.gate,[.late_findings[].id]]')"
checkeq "…and convergence counts the in-diff reopen as in-diff (1) and the outside-diff one outside (1)" '{"n":1,"o":1}' "$(rt next_cycle "{\"run_id\":\"$WID\",\"force\":true,\"snapshot\":\"$WK\",\"artifact_path\":\"/tmp/rt-v19/p24/plan.md\"}" | jq -c '.convergence[-1] | {n:.new_must_fix_findings,o:(.outside_diff_must_fix // 0)}')"

print "== confirmation_scope=full and runs created before it keep the old behaviour =="
FRID=$(rt create_run '{"name":"full","lanes":[{"lane":"claude","role":"verify"},{"lane":"muse","role":"discover"}],"base_dir":"/tmp/rt-v19/p15","confirmation_scope":"full","snapshot":"f1"}' | jq -r .run_id)
check "full: a fake snapshot without a file is fine" '"cycle": 2' "$(rt next_cycle "{\"run_id\":\"$FRID\",\"snapshot\":\"f2\",\"force\":true}")"
FL() { rt ledger_add "$(jq -nc --arg r $FRID --arg s "$1" --arg d "$2" --arg l "$3" --argjson x "${4:-{\}}" '{run_id:$r,severity:$s,description:$d,lane:$l} + $x')"; }
check "full: scope is refused in cycle 2" 'confirmation_scope=full' "$(FL MAJOR "x" muse '{"scope":"outside_diff"}')"
FL MAJOR "x" muse '{"repro":"r"}' >/dev/null
rt apply_consensus "{\"run_id\":\"$FRID\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$FRID\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":2,\"note\":\"f\"}" >/dev/null
rt attest "{\"run_id\":\"$FRID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"e\"}]}" >/dev/null
OUT=$(rt gate_status "{\"run_id\":\"$FRID\"}")
check "full: a fixed, attested cycle-2 MAJOR still holds for confirmation" 'cycle 2 adopted 1 new CRITICAL/MAJOR (F-001)' "$OUT"
check "close_run records the cycle's new must-fixes (the residue of a capped run)" '["F-001"]' "$(rt close_run "{\"run_id\":\"$FRID\",\"reason\":\"t\"}" | jq -c .gate_at_close.new_must_fix_this_cycle)"
OID=$(rt create_run '{"name":"old","lanes":[{"lane":"claude","role":"verify"},{"lane":"muse","role":"discover"}],"base_dir":"/tmp/rt-v19/p16"}' | jq -r .run_id)
jq 'del(.confirmation_scope, .cycle_diffs, .server_version, .carried_from) | .findings |= map(del(.scope, .carried_from))' $T/p16/review-run/tracker.json > $T/p16/t.json && mv $T/p16/t.json $T/p16/review-run/tracker.json
check "a pre-change run loads as full, with no server_version" '["full",null]' "$(rt get_run "{\"run_id\":\"$OID\"}" | jq -c '[.confirmation_scope, .server_version]')"
check "…and takes a snapshot without a file, as before" '"strategy": "review"' "$(rt next_cycle "{\"run_id\":\"$OID\",\"snapshot\":\"o2\",\"force\":true}")"
checknot "…with no scope section in its skeletons" 'Scope of this cycle' "$(rt add_lane "{\"run_id\":\"$OID\",\"lane\":\"grok\",\"role\":\"discover\"}")"

print "== a re-report aimed at a merged finding lands on the live original and reopens its fix =="
# r: CRITICAL F-002 merged into F-001; F-001 fixed and attested in cycle 2; F-002 re-reported in cycle 3
mkdir -p $T/r32
RA=$(rt create_run '{"name":"alias","lanes":[{"lane":"claude","role":"verify"},{"lane":"muse","role":"discover"},{"lane":"grok","role":"discover"},{"lane":"codex","role":"discover"}],"base_dir":"/tmp/rt-v19/r32","cycle_cap":4,"confirmation_scope":"full"}' | jq -r .run_id)
RAL() { rt ledger_add "$(jq -nc --arg r $RA --arg s "$1" --arg d "$2" --arg l "$3" --argjson x "${4:-{\}}" '{run_id:$r,severity:$s,description:$d,lane:$l,repro:"r"} + $x')"; }
RALANES() { mkdir -p $T/r32/review-run/c$1; for l in claude muse grok codex; do print x > $T/r32/$l-$1.md; rt assign_task "{\"run_id\":\"$RA\",\"lane\":\"$l\",\"prompt_file\":\"/tmp/rt-v19/r32/$l-$1.md\"}" >/dev/null; print "ok\nVERDICT: SHIP" > $T/r32/review-run/c$1/$l-a1.md; rt record_result "{\"run_id\":\"$RA\",\"lane\":\"$l\"}" >/dev/null; done; }
RAL CRITICAL "tokens are logged" muse >/dev/null; RAL CRITICAL "the token is written to the log" grok >/dev/null
rt apply_consensus "{\"run_id\":\"$RA\"}" >/dev/null
rt link_duplicate "{\"run_id\":\"$RA\",\"finding_id\":\"F-002\",\"duplicate_of\":\"F-001\",\"force\":true}" >/dev/null
rt next_cycle "{\"run_id\":\"$RA\",\"force\":true}" >/dev/null
rt adjudicate "{\"run_id\":\"$RA\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":2,\"note\":\"redacted\"}" >/dev/null
rt attest "{\"run_id\":\"$RA\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"e\"}]}" >/dev/null
rt next_cycle "{\"run_id\":\"$RA\",\"force\":true}" >/dev/null
OUT=$(rt ledger_add "{\"run_id\":\"$RA\",\"severity\":\"CRITICAL\",\"description\":\"tokens still reach the log\",\"lane\":\"codex\",\"duplicate_of\":\"F-002\"}")
checkeq "duplicate_of a merged finding resolves to the live original" '["F-001","F-002"]' "$(print -r -- "$OUT" | jq -c '[.finding_id,.resolved_from]')"
check "…and reopens it (the report is later than its fix)" 'reopened F-001' "$OUT"
RALANES 3
OUT=$(rt gate_status "{\"run_id\":\"$RA\"}")
checkeq "the gate holds: the old FIXED attestation does not answer the new report" 'HELD' "$(print -r -- "$OUT" | jq -r .gate)"
checkeq "adjudicate and attest aimed at the merged finding act on the original too" '["F-001","F-002",3]' "$(rt adjudicate "{\"run_id\":\"$RA\",\"finding_id\":\"F-002\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":3,\"note\":\"redacted for real\"}" | jq -c '[.id,.resolved_from,.cycle_fixed]')"
checkeq "…attest F-002 FIXED is recorded on F-001" 'F-001' "$(rt attest "{\"run_id\":\"$RA\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-002\",\"stance\":\"FIXED\",\"evidence\":\"e\"}]}" | jq -r '.applied[0].finding_id')"
check "…the new fix is attested but no review has covered it yet: the gate still holds, naming the finding" 'cycle 3 adopted 1 new CRITICAL/MAJOR (F-001)' "$(rt gate_status "{\"run_id\":\"$RA\"}")"

print "== linking a finding that carries a later re-report into a fixed original reopens the original =="
# two CRITICALs fixed in cycle 2; F-002 re-reported in cycle 3 (reopened); then F-002 linked into F-001 with force
mkdir -p $T/r33
RB=$(rt create_run '{"name":"chrono","lanes":[{"lane":"claude","role":"verify"},{"lane":"muse","role":"discover"},{"lane":"grok","role":"discover"},{"lane":"codex","role":"discover"}],"base_dir":"/tmp/rt-v19/r33","cycle_cap":4,"confirmation_scope":"full"}' | jq -r .run_id)
RBL() { rt ledger_add "$(jq -nc --arg r $RB --arg s "$1" --arg d "$2" --arg l "$3" --argjson x "${4:-{\}}" '{run_id:$r,severity:$s,description:$d,lane:$l,repro:"r"} + $x')"; }
RBL CRITICAL "retries are unbounded" muse >/dev/null; RBL CRITICAL "the retry loop never stops" grok >/dev/null
rt apply_consensus "{\"run_id\":\"$RB\"}" >/dev/null
rt next_cycle "{\"run_id\":\"$RB\",\"force\":true}" >/dev/null
for f in F-001 F-002; do rt adjudicate "{\"run_id\":\"$RB\",\"finding_id\":\"$f\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":2,\"note\":\"capped\"}" >/dev/null; done
rt attest "{\"run_id\":\"$RB\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"e\"},{\"finding_id\":\"F-002\",\"stance\":\"FIXED\",\"evidence\":\"e\"}]}" >/dev/null
rt next_cycle "{\"run_id\":\"$RB\",\"force\":true}" >/dev/null
rt ledger_add "{\"run_id\":\"$RB\",\"severity\":\"CRITICAL\",\"description\":\"retries still unbounded\",\"lane\":\"codex\",\"duplicate_of\":\"F-002\"}" >/dev/null
mkdir -p $T/r33/review-run/c3; for l in claude muse grok codex; do print x > $T/r33/$l.md; rt assign_task "{\"run_id\":\"$RB\",\"lane\":\"$l\",\"prompt_file\":\"/tmp/rt-v19/r33/$l.md\"}" >/dev/null; print "ok\nVERDICT: SHIP" > $T/r33/review-run/c3/$l-a1.md; rt record_result "{\"run_id\":\"$RB\",\"lane\":\"$l\"}" >/dev/null; done
OUT=$(rt link_duplicate "{\"run_id\":\"$RB\",\"finding_id\":\"F-002\",\"duplicate_of\":\"F-001\",\"force\":true}")
check "the link reopens the surviving original: the merged finding's cycle-3 re-report is later than its fix" 'reopened F-001' "$OUT"
OUT=$(rt gate_status "{\"run_id\":\"$RB\"}")
checkeq "after the link the gate still holds" 'HELD' "$(print -r -- "$OUT" | jq -r .gate)"

print "== a fix is confirmed only by a review pointed at a revision declared after it, whatever the call order =="
# propose cycle of a diff run with a finding of its own (a NOTE) on the ledger before the proposals are applied
mkdir -p $T/r31
print "# plan\n1. a\n2. b\n3. c\n" > $T/r31/plan.md; N1=$(sha $T/r31/plan.md)
RC=$(rt create_run "$(jq -nc --arg h $N1 '{name:"note",lanes:[{lane:"claude",role:"verify"},{lane:"muse",role:"discover"},{lane:"grok",role:"discover"}],base_dir:"/tmp/rt-v19/r31",cycle_cap:5,snapshot:$h,artifact_path:"/tmp/rt-v19/r31/plan.md"}')" | jq -r .run_id)
RCL() { rt ledger_add "$(jq -nc --arg r $RC --arg s "$1" --arg d "$2" --arg l "$3" --argjson x "${4:-{\}}" '{run_id:$r,severity:$s,description:$d,lane:$l,repro:"r"} + $x')" >/dev/null; }
RCN() { rt next_action "{\"run_id\":\"$RC\"}"; }
RCL MAJOR "c1 a" muse; RCL MAJOR "c1 b" grok
rt apply_consensus "{\"run_id\":\"$RC\"}" >/dev/null
print "# plan\n1. a!\n2. b!\n3. c\n" > $T/r31/plan.md; N2=$(sha $T/r31/plan.md)
rt gate_status "{\"run_id\":\"$RC\",\"snapshot\":\"$N2\",\"artifact_path\":\"/tmp/rt-v19/r31/plan.md\"}" >/dev/null
for f in F-001 F-002; do rt adjudicate "{\"run_id\":\"$RC\",\"finding_id\":\"$f\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":1,\"note\":\"fixed\"}" >/dev/null; done
rt attest "{\"run_id\":\"$RC\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"e\"},{\"finding_id\":\"F-002\",\"stance\":\"FIXED\",\"evidence\":\"e\"}]}" >/dev/null
rt next_cycle "{\"run_id\":\"$RC\",\"snapshot\":\"$N2\",\"artifact_path\":\"/tmp/rt-v19/r31/plan.md\",\"force\":true}" >/dev/null
RCL CRITICAL "c2 a" muse '{"scope":"in_diff"}'; RCL MAJOR "c2 b" grok '{"scope":"in_diff"}'      # F-003, F-004: 2 >= 2 -> propose
rt apply_consensus "{\"run_id\":\"$RC\"}" >/dev/null
check "cycle 3 runs the propose strategy" '"strategy": "propose"' "$(rt next_cycle "{\"run_id\":\"$RC\",\"snapshot\":\"$N2\",\"artifact_path\":\"/tmp/rt-v19/r31/plan.md\",\"force\":true}")"
rt ledger_add "{\"run_id\":\"$RC\",\"severity\":\"NOTE\",\"description\":\"operator note of this cycle\",\"scope\":\"outside_diff\"}" >/dev/null   # F-005
rt adjudicate "{\"run_id\":\"$RC\",\"finding_id\":\"F-005\",\"disposition\":\"STALE\"}" >/dev/null
print propose > $T/r31/pp.md
RCN | jq -c '.now[] | select(.args.kind=="propose") | .args' | while read -r a; do
  PT=$(rt assign_task "$(print -r -- "$a" | jq -c '. + {prompt_file:"/tmp/rt-v19/r31/pp.md"}')"); print "patch" > $(print -r -- "$PT" | jq -r .output_file)
done
RCN | jq -c '.waiting[].then.args' | while read -r a; do rt record_result "$a" >/dev/null; done
print "# plan\n1. a!\n2. b! (retry)\n3. c (timeout)\n" > $T/r31/plan.md; N3=$(sha $T/r31/plan.md)
RCN | jq -c '.now[].then.args' | while read -r a; do rt adjudicate "$a" >/dev/null; done
OUT=$(RCN)
checkeq "applied, with a finding of this cycle on the ledger: next_action still asks for the post-proposal snapshot" 'gate_status' "$(print -r -- "$OUT" | jq -r '.now[0].tool')"
OUT=$(rt gate_status "$(print -r -- "$OUT" | jq -c '.now[0].args + {snapshot:"'$N3'"}')")
check "…and recording it moves the cycle's diff to the post-proposal revision (the NOTE does not pin the old diff)" "$T/r31/review-run/snapshots/$N3.md" "$(print -r -- "$OUT" | jq -r .plan_diff_cmd)"
AL=$(RCN | jq -r '.now[0].args.lane')
rt attest "$(jq -nc --arg r $RC --arg l "$AL" '{run_id:$r,lane:$l,attestations:[{finding_id:"F-003",stance:"FIXED",evidence:"e"},{finding_id:"F-004",stance:"FIXED",evidence:"e"}]}')" >/dev/null
print x > $T/r31/muse.md
check "the discover lane diffs old revision -> post-proposal revision" "$N3.md" "$(rt assign_task "{\"run_id\":\"$RC\",\"lane\":\"muse\",\"prompt_file\":\"/tmp/rt-v19/r31/muse.md\"}" | jq -r .plan_diff_cmd)"
mkdir -p $T/r31/review-run/c3; print "ok\nVERDICT: SHIP" > $T/r31/review-run/c3/muse-a1.md; rt record_result "{\"run_id\":\"$RC\",\"lane\":\"muse\"}" >/dev/null
print x > $T/r31/claude.md; rt assign_task "{\"run_id\":\"$RC\",\"lane\":\"claude\",\"prompt_file\":\"/tmp/rt-v19/r31/claude.md\"}" >/dev/null; print "ok\nVERDICT: SHIP" > $T/r31/review-run/c3/claude-a1.md; rt record_result "{\"run_id\":\"$RC\",\"lane\":\"claude\"}" >/dev/null
OUT=$(rt gate_status "{\"run_id\":\"$RC\"}")
checkeq "reviewed after the fixes, on the revision that holds them: the gate opens" '["OPEN",[]]' "$(print -r -- "$OUT" | jq -c '[.gate,.unconfirmed_must_fix]')"
# the same cycle with the calls in the unsafe order: the review lanes go out first, the fix lands after
mkdir -p $T/r31b
print "# plan\n1. a\n2. b\n" > $T/r31b/plan.md; U1=$(sha $T/r31b/plan.md)
RD=$(rt create_run "$(jq -nc --arg h $U1 '{name:"order",lanes:[{lane:"claude",role:"verify"},{lane:"muse",role:"discover"}],base_dir:"/tmp/rt-v19/r31b",cycle_cap:4,snapshot:$h,artifact_path:"/tmp/rt-v19/r31b/plan.md"}')" | jq -r .run_id)
RDLANES() { mkdir -p $T/r31b/review-run/c$1; for l in claude muse; do print x > $T/r31b/$l-$1.md; rt assign_task "{\"run_id\":\"$RD\",\"lane\":\"$l\",\"prompt_file\":\"/tmp/rt-v19/r31b/$l-$1.md\"}" >/dev/null; print "ok\nVERDICT: SHIP" > $T/r31b/review-run/c$1/$l-a1.md; rt record_result "{\"run_id\":\"$RD\",\"lane\":\"$l\"}" >/dev/null; done; }
rt ledger_add "{\"run_id\":\"$RD\",\"severity\":\"CRITICAL\",\"description\":\"step 2 drops data\",\"lane\":\"muse\",\"repro\":\"r\"}" >/dev/null
rt apply_consensus "{\"run_id\":\"$RD\"}" >/dev/null
RDLANES 1
rt next_cycle "{\"run_id\":\"$RD\",\"snapshot\":\"$U1\",\"artifact_path\":\"/tmp/rt-v19/r31b/plan.md\"}" >/dev/null
RDLANES 2                                                           # cycle 2's lanes review the UNFIXED plan (diff U1..U1)
print "# plan\n1. a\n2. b, keeping the data\n" > $T/r31b/plan.md; U2=$(sha $T/r31b/plan.md)
rt adjudicate "{\"run_id\":\"$RD\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":2,\"note\":\"fixed after the review\"}" >/dev/null
rt gate_status "{\"run_id\":\"$RD\",\"snapshot\":\"$U2\",\"artifact_path\":\"/tmp/rt-v19/r31b/plan.md\"}" >/dev/null
rt attest "{\"run_id\":\"$RD\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"e\"}]}" >/dev/null
OUT=$(rt gate_status "{\"run_id\":\"$RD\"}")
checkeq "a cycle-1 CRITICAL fixed after the confirmation cycle's lanes went out: fixed, attested on the gated revision, still HELD" 'HELD' "$(print -r -- "$OUT" | jq -r .gate)"
check "…the reason names the finding: no review of the gated revision covers the fix" '1 fix(es) not covered by a review of the gated revision (F-001): no returned review was pointed at a revision declared after the fix landed — next_cycle for a confirmation round' "$OUT"
checkeq "…next_action: another cycle" 'next_cycle' "$(rt next_action "{\"run_id\":\"$RD\"}" | jq -r '.now[0].tool')"
check "next_cycle refuses to reuse a recorded revision the plan file has moved past" 'changed since gate_status recorded' "$(print "# plan\n1. a\n2. b, keeping all the data\n" > $T/r31b/plan.md; rt next_cycle "{\"run_id\":\"$RD\"}")"
print "# plan\n1. a\n2. b, keeping the data\n" > $T/r31b/plan.md
rt next_cycle "{\"run_id\":\"$RD\"}" >/dev/null
RDLANES 3
checkeq "a cycle whose diff ends at the fixed revision confirms it: OPEN" 'OPEN' "$(rt gate_status "{\"run_id\":\"$RD\"}" | jq -r .gate)"

print "== next_action always has a step: carried proposal ownership, an empty proposal =="
mkdir -p $T/r35a $T/r35b
RE=$(rt create_run '{"name":"psrc","lanes":[{"lane":"claude","role":"verify"},{"lane":"muse","role":"discover"},{"lane":"grok","role":"discover"}],"base_dir":"/tmp/rt-v19/r35a","cycle_cap":3,"confirmation_scope":"full"}' | jq -r .run_id)
rt ledger_add "{\"run_id\":\"$RE\",\"severity\":\"CRITICAL\",\"description\":\"no rollback\",\"lane\":\"muse\",\"repro\":\"r\"}" >/dev/null
rt apply_consensus "{\"run_id\":\"$RE\"}" >/dev/null
print propose > $T/r35a/pp.md
rt assign_task "{\"run_id\":\"$RE\",\"lane\":\"claude\",\"prompt_file\":\"/tmp/rt-v19/r35a/pp.md\",\"kind\":\"propose\",\"finding_ids\":[\"F-001\"]}" >/dev/null     # in flight when the run closes
checkeq "the source run has a proposal owner and no proposal" '["claude",null]' "$(rt get_run "{\"run_id\":\"$RE\"}" | jq -c '.findings[0] | [.proposed_by,.proposal]')"
rt close_run "{\"run_id\":\"$RE\",\"reason\":\"restart\",\"force\":true}" >/dev/null
RF=$(rt create_run "{\"name\":\"pdst\",\"lanes\":[{\"lane\":\"claude\",\"role\":\"verify\"},{\"lane\":\"muse\",\"role\":\"discover\"},{\"lane\":\"grok\",\"role\":\"discover\"}],\"base_dir\":\"/tmp/rt-v19/r35b\",\"cycle_cap\":4,\"confirmation_scope\":\"full\",\"carry_from\":\"$RE\"}" | jq -r .run_id)
checkeq "carry_from does not carry proposal ownership without a proposal" '[null,null]' "$(rt get_run "{\"run_id\":\"$RF\"}" | jq -c '.findings[0] | [.proposed_by,.proposal]')"
RFL() { rt ledger_add "{\"run_id\":\"$RF\",\"severity\":\"MAJOR\",\"description\":\"$1\",\"lane\":\"grok\",\"repro\":\"r\"}" >/dev/null; rt apply_consensus "{\"run_id\":\"$RF\"}" >/dev/null; }
RFFIX() { rt adjudicate "{\"run_id\":\"$RF\",\"finding_id\":\"$1\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":$2,\"note\":\"fixed\"}" >/dev/null; rt attest "{\"run_id\":\"$RF\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"$1\",\"stance\":\"FIXED\",\"evidence\":\"e\"}]}" >/dev/null; }
RFL "c1 new"; RFFIX F-002 1; rt next_cycle "{\"run_id\":\"$RF\",\"force\":true}" >/dev/null
RFL "c2 new"; RFFIX F-003 2
check "the carrying run reaches the propose strategy" '"strategy": "propose"' "$(rt next_cycle "{\"run_id\":\"$RF\",\"force\":true}")"
OUT=$(rt next_action "{\"run_id\":\"$RF\"}")
checkeq "carry -> propose: next_action assigns the proposal for the carried finding again" '["propose","assign_task","propose",["F-001"]]' "$(print -r -- "$OUT" | jq -c '[.phase,.now[0].tool,.now[0].args.kind,.now[0].args.finding_ids]')"
PT=$(rt assign_task "$(print -r -- "$OUT" | jq -c '.now[0].args + {prompt_file:"/tmp/rt-v19/r35a/pp.md"}')")
rt record_result "{\"run_id\":\"$RF\",\"lane\":\"$(print -r -- "$PT" | jq -r .lane)\",\"kind\":\"propose\",\"task_id\":\"$(print -r -- "$PT" | jq -r .task_id)\"}" >/dev/null   # the proposal comes back empty
OUT=$(rt next_action "{\"run_id\":\"$RF\"}")
checkeq "an empty proposal: next_action still has a step (the fix is authored in-session, then recorded)" '[1,"adjudicate",3]' "$(print -r -- "$OUT" | jq -c '[(.now|length),.now[0].then.tool,.now[0].then.args.cycle_fixed]')"

print "== one event order: a report after a dismissal, a merge into a dismissed finding, a report after a fix in its own cycle =="
mkdir -p $T/r41
RG=$(rt create_run '{"name":"order","lanes":[{"lane":"claude","role":"verify"},{"lane":"muse","role":"discover"},{"lane":"grok","role":"discover"},{"lane":"codex","role":"verify"}],"base_dir":"/tmp/rt-v19/r41","cycle_cap":4,"confirmation_scope":"full"}' | jq -r .run_id)
RGL() { rt ledger_add "$(jq -nc --arg r $RG --arg s "$1" --arg d "$2" --arg l "$3" --argjson x "${4:-{\}}" '{run_id:$r,severity:$s,description:$d,lane:$l} + $x')"; }
RGG() { rt gate_status "{\"run_id\":\"$RG\"}"; }
check "a finding cannot be dated into a later cycle" 'cycle_added 5 is later than the current cycle 1' "$(RGL MAJOR "x" muse '{"cycle_added":5}')"
RGL CRITICAL "queue is unbounded" muse >/dev/null                                                  # F-001
rt adjudicate "{\"run_id\":\"$RG\",\"finding_id\":\"F-001\",\"disposition\":\"ADJUDICATED-INVALID\",\"note\":\"bounded at q.py:9\"}" >/dev/null
checkeq "a dismissed CRITICAL does not hold the gate" '[]' "$(RGG | jq -c .unadjudicated_must_fix)"
OUT=$(RGL CRITICAL "the queue has no bound on the retry path" grok '{"duplicate_of":"F-001"}')
check "a re-report recorded after the dismissal re-opens it" 'F-001 was adjudicated ADJUDICATED-INVALID; this report came after that, so the defect is open again' "$(print -r -- "$OUT" | jq -r .readjudicate)"
OUT=$(RGG)
rt adjudicate "{\"run_id\":\"$RG\",\"finding_id\":\"F-001\",\"disposition\":\"ADJUDICATED-INVALID\",\"force\":true,\"note\":\"the retry path shares the bound\"}" >/dev/null
checkeq "adjudicated again: dismissed again" '[]' "$(RGG | jq -c .unadjudicated_must_fix)"
# refutations on record do not answer a report that came after the adjudication they produced
RGL MAJOR "cache is never invalidated" muse >/dev/null                                             # F-002
rt attest "{\"run_id\":\"$RG\",\"lane\":\"grok\",\"attestations\":[{\"finding_id\":\"F-002\",\"stance\":\"REFUTE\",\"evidence\":\"invalidated at c.py:4\"}]}" >/dev/null
rt attest "{\"run_id\":\"$RG\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-002\",\"stance\":\"REFUTE\",\"evidence\":\"c.py:4 clears it\"}]}" >/dev/null
check "two evidenced refutations dismiss a finding (unchanged)" '"F-002"' "$(rt apply_consensus "{\"run_id\":\"$RG\"}" | jq -c .adjudicated_invalid)"
check "the next cycle's ledger text for the verify lanes shows both dismissed" 'F-002 MAJOR [ADJUDICATED-INVALID]' "$(rt next_cycle "{\"run_id\":\"$RG\",\"force\":true}" | jq -r .ledger_text)"
RGL MAJOR "the cache is stale after a write" codex '{"duplicate_of":"F-002"}' >/dev/null           # a verify lane's re-report: not blind, so not independent
OUT=$(rt apply_consensus "{\"run_id\":\"$RG\"}")
checkeq "apply_consensus does not dismiss it again on the old refutations" '[]' "$(print -r -- "$OUT" | jq -c .adjudicated_invalid)"
check "…it goes to the adjudicator" 'F-002: refuted by grok+claude, but it was reported again after being adjudicated ADJUDICATED-INVALID' "$OUT"
for l in claude muse grok codex; do rt abandon_lane "{\"run_id\":\"$RG\",\"lane\":\"$l\"}" >/dev/null; done
OUT=$(rt next_action "{\"run_id\":\"$RG\"}")
checkeq "next_action: adjudicate phase, never apply_consensus for it" '["adjudicate",false]' "$(print -r -- "$OUT" | jq -c '[.phase, ([.now[].tool] | index("apply_consensus") != null)]')"
rt adjudicate "{\"run_id\":\"$RG\",\"finding_id\":\"F-002\",\"disposition\":\"ADJUDICATED-INVALID\",\"force\":true,\"note\":\"c.py:4 covers the write path too\"}" >/dev/null
checkeq "adjudicated again by the operator: nothing unadjudicated" '[]' "$(RGG | jq -c .unadjudicated_must_fix)"
# merging an unanswered report into a dismissed finding (force) does not hide it
RGL CRITICAL "retries can overflow the queue" grok >/dev/null                                      # F-003
OUT=$(rt link_duplicate "{\"run_id\":\"$RG\",\"finding_id\":\"F-003\",\"duplicate_of\":\"F-001\",\"force\":true}")
check "a forced merge into an ADJUDICATED-INVALID finding says the defect is open again" 'brings a report that adjudication did not answer' "$(print -r -- "$OUT" | jq -r .readjudicate)"
checkeq "…and the gate holds the merged defect" '["F-001"]' "$(RGG | jq -c .unadjudicated_must_fix)"
rt adjudicate "{\"run_id\":\"$RG\",\"finding_id\":\"F-003\",\"disposition\":\"ADOPTED\",\"force\":true,\"note\":\"real on the retry path\",\"evidence\":\"q.py:31\",\"cycle_fixed\":2}" >/dev/null
rt attest "{\"run_id\":\"$RG\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"bounded\"}]}" >/dev/null
checkeq "adjudicated through the merged id: the defect (F-001) is ADOPTED, fixed and attested" '[[],[]]' "$(RGG | jq -c '[.unadjudicated_must_fix,.unresolved_must_fix]')"
# a report recorded after the fix reopens it, in the fix's own cycle too; a re-recorded fix needs its own attestation
OUT=$(RGL CRITICAL "still overflows under load" codex '{"duplicate_of":"F-001"}')
check "a re-report recorded after the fix, in the same cycle, reopens it" 'reopened F-001' "$OUT"
rt adjudicate "{\"run_id\":\"$RG\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"force\":true,\"note\":\"bounded under load\",\"cycle_fixed\":2}" >/dev/null
check "the new fix needs its own FIXED attestation: the earlier one predates it" 'F-001(fixed c2, no FIXED attestation yet)' "$(RGG)"
rt attest "{\"run_id\":\"$RG\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"NOT-FIXED\",\"evidence\":\"still overflows at 10k\"}],\"force\":true}" >/dev/null
OUT=$(rt next_action "{\"run_id\":\"$RG\"}")
check "attested NOT-FIXED: next_action asks for the fix again, not for another attestation of the same fix" 'fix F-001 again in the artifact: claude attested the c2 fix NOT-FIXED (still overflows at 10k)' "$(print -r -- "$OUT" | jq -r '.now[0].edit')"
rt adjudicate "$(print -r -- "$OUT" | jq -c '.now[0].then.args')" >/dev/null
OUT=$(rt next_action "{\"run_id\":\"$RG\"}")
checkeq "fixed again: the attestation goes to a lane that has not attested it this cycle (claude has)" '["attest","muse"]' "$(print -r -- "$OUT" | jq -c '[.now[0].args.kind,.now[0].args.lane]')"
for l in muse grok codex; do rt attest "{\"run_id\":\"$RG\",\"lane\":\"$l\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"PARTIAL\",\"evidence\":\"ok at 10k, not at 100k\"}]}" >/dev/null; done
rt adjudicate "{\"run_id\":\"$RG\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"force\":true,\"note\":\"bounded at any load\",\"cycle_fixed\":2}" >/dev/null
OUT=$(rt next_action "{\"run_id\":\"$RG\"}")
print attest > $T/r41/att.md
PT=$(rt assign_task "$(print -r -- "$OUT" | jq -c '.now[0].args + {prompt_file:"/tmp/rt-v19/r41/att.md"}')")
checkeq "every lane has attested it this cycle: the record call next_action gives replaces the lane's earlier attestation" 'true' "$(rt next_action "{\"run_id\":\"$RG\"}" | jq -c '.waiting[0].then.args.force')"
print "ATTEST F-001: FIXED — holds at 100k" > $(print -r -- "$PT" | jq -r .output_file)
checkeq "…and it lands" '["F-001:FIXED"]' "$(rt record_result "$(rt next_action "{\"run_id\":\"$RG\"}" | jq -c '.waiting[0].then.args')" | jq -c .applied)"
checkeq "…the fix is attested FIXED" '[]' "$(RGG | jq -c .unresolved_must_fix)"

print "== next_action is total: nobody in the run may attest a fix -> it asks for a lane that can =="
mkdir -p $T/r42
RH=$(rt create_run '{"name":"total","lanes":[{"lane":"claude","role":"verify"},{"lane":"muse","role":"discover"}],"base_dir":"/tmp/rt-v19/r42","cycle_cap":4,"confirmation_scope":"full"}' | jq -r .run_id)
RHL() { rt ledger_add "{\"run_id\":\"$RH\",\"severity\":\"MAJOR\",\"description\":\"$1\",\"lane\":\"$2\",\"repro\":\"r\"}" >/dev/null; }
RHFIX() { rt adjudicate "{\"run_id\":\"$RH\",\"finding_id\":\"$1\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":$2,\"note\":\"fixed\"}" >/dev/null; rt attest "{\"run_id\":\"$RH\",\"lane\":\"$3\",\"attestations\":[{\"finding_id\":\"$1\",\"stance\":\"FIXED\",\"evidence\":\"e\"}]}" >/dev/null; }
RHL "no timeout" muse; RHL "the call can hang" claude                     # F-001, F-002: the same defect, found by both lanes
rt apply_consensus "{\"run_id\":\"$RH\"}" >/dev/null
rt next_cycle "{\"run_id\":\"$RH\",\"force\":true}" >/dev/null
RHL "c2 a" muse; RHL "c2 b" claude                                        # F-003, F-004
rt apply_consensus "{\"run_id\":\"$RH\"}" >/dev/null
RHFIX F-003 2 claude; RHFIX F-004 2 muse
check "cycle 3 runs the propose strategy" '"strategy": "propose"' "$(rt next_cycle "{\"run_id\":\"$RH\",\"force\":true}")"
print propose > $T/r42/pp.md
for pair in "claude F-001" "muse F-002"; do
  PT=$(rt assign_task "{\"run_id\":\"$RH\",\"lane\":\"${pair%% *}\",\"prompt_file\":\"/tmp/rt-v19/r42/pp.md\",\"kind\":\"propose\",\"finding_ids\":[\"${pair##* }\"]}")
  print patch > $(print -r -- "$PT" | jq -r .output_file)
  rt record_result "{\"run_id\":\"$RH\",\"lane\":\"${pair%% *}\",\"kind\":\"propose\",\"task_id\":\"$(print -r -- "$PT" | jq -r .task_id)\"}" >/dev/null
done
rt link_duplicate "{\"run_id\":\"$RH\",\"finding_id\":\"F-002\",\"duplicate_of\":\"F-001\",\"force\":true}" >/dev/null
rt adjudicate "{\"run_id\":\"$RH\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":3,\"note\":\"proposal applied\"}" >/dev/null
check "both lanes proposed a fix for the merged defect: neither may attest it" 'authored the proposed fix' "$(rt attest "{\"run_id\":\"$RH\",\"lane\":\"muse\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"e\"}]}")"
OUT=$(rt next_action "{\"run_id\":\"$RH\"}")
checkeq "nobody may attest it: next_action asks for a lane that authored no fix" '["propose","add_lane","verify"]' "$(print -r -- "$OUT" | jq -c '[.phase,.now[0].tool,.now[0].args.role]')"
rt add_lane "$(print -r -- "$OUT" | jq -c '.now[0].args + {lane:"codex"}')" >/dev/null
OUT=$(rt next_action "{\"run_id\":\"$RH\"}")
checkeq "the new lane gets the attestation" '["assign_task","attest","codex",["F-001"]]' "$(print -r -- "$OUT" | jq -c '[.now[0].tool,.now[0].args.kind,.now[0].args.lane,.now[0].args.finding_ids]')"
rt attest "{\"run_id\":\"$RH\",\"lane\":\"codex\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"e\"}]}" >/dev/null
checkeq "attested: the narrow review is next" '["review",["claude","muse","codex"]]' "$(rt next_action "{\"run_id\":\"$RH\"}" | jq -c '[.phase,[.now[]|select(.tool=="assign_task")|.args.lane]]')"

print "== stderr must be clean =="
check "no server stderr" '0' "$(grep -vc '^$' $T/stderr.log 2>/dev/null || echo 0)"
print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
