#!/bin/zsh
# v1.3 contract test: stances, tagged lanes, consensus gate, attestations,
# apply_consensus, propose, add_lane, lane_stats, convergence, legacy rule,
# and lossless migration of a real pre-1.3 tracker.
# Usage: zsh test-v13.sh [path-to-a-real-pre-1.3-tracker.json]
# Isolated: copies the server to $T (INDEX_PATH follows the file). Lives OUTSIDE $T.
set -u
TD=${0:A:h}   # this test dir; the server under test is ../server
export REVIEW_TRACKER_COMPANION_ROOT=${REVIEW_TRACKER_COMPANION_ROOT:-$TD/../companions}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
SRC=${SRC:-$TD/../server/review-tracker.mjs}
T=/tmp/rt-v13
LEGACY=${1:-}   # optional: path to a real pre-1.3 tracker.json for the migration check

rm -rf $T && mkdir -p $T/p1 $T/p2 $T/legacy/review-run
cp "$SRC" $T/server.mjs
cp "$(dirname $SRC)/jev.mjs" $T/jev.mjs && cp "$(dirname $SRC)/impl.mjs" $T/impl.mjs && cp "$(dirname $SRC)/prompts.mjs" "$(dirname $SRC)/jev-integrity.mjs" "$(dirname $SRC)/gate-model.mjs" $T/   # sibling modules (jev v1.4+, impl v1.7)
ln -s "$(dirname $SRC)/node_modules" $T/node_modules
echo '{}' > $T/runs-index.json

rt() { # rt <tool> <json-args> -> result text; TOOL-ERROR:/JSONRPC-ERROR: on failure
  local tool=$1 args=$2
  ( printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}'
    sleep 0.15
    printf '%s\n' "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"$tool\",\"arguments\":$args}}"
    sleep 0.3 ) | "$NODE" $T/server.mjs 2>>$T/stderr.log \
    | jq -r 'select(.id==2) | if .error then "JSONRPC-ERROR: \(.error.message)" elif .result.isError then "TOOL-ERROR: \(.result.content[0].text)" else .result.content[0].text end'
}
pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:400}"; fi }
checknot() { if [[ "$3" != *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  must NOT contain: $2\n  got: ${3:0:400}"; fi }

print "== create_run: stances, tagged lanes, gate_rule =="
check "invalid lane id refused" 'invalid lane id "gpt"' "$(rt create_run '{"name":"x","lanes":["gpt"],"base_dir":"/tmp/rt-v13/p1"}')"
check "attack lane refused in adversary mode" 'attack stance only valid in combo' "$(rt create_run '{"name":"x","lanes":[{"lane":"grok","role":"attack"}],"base_dir":"/tmp/rt-v13/p1"}')"
check "combo needs an attack lane" 'needs >=1 voting lane' "$(rt create_run '{"name":"x","mode":"combo","lanes":["claude"],"base_dir":"/tmp/rt-v13/p1"}')"
OUT=$(rt create_run '{"name":"c13","mode":"combo","lanes":["claude",{"lane":"codex-blind","role":"discover"},{"lane":"muse","role":"adversary"},{"lane":"grok","role":"attack"}],"base_dir":"/tmp/rt-v13/p1","confirmation_scope":"full"}')
RID=$(print -r -- "$OUT" | jq -r .run_id)
check "run created" "r-" "$RID"
check "default gate_rule consensus" '"gate_rule": "consensus"' "$OUT"
check "legacy adversary maps to verify" '"muse": {
      "role": "verify"' "$OUT"
check "discover guidance says BLIND" 'prompt must be BLIND' "$OUT"
check "tagged lane resolves claude... codex companion" 'codex-companion.mjs' "$(print -r -- "$OUT" | jq -r '.lanes["codex-blind"].companion')"

print "== review tasks under consensus: verdict line optional =="
for l in claude codex-blind muse grok; do print "prompt for $l" > $T/p1/$l.md; done
for l in claude codex-blind muse grok; do rt assign_task "{\"run_id\":\"$RID\",\"lane\":\"$l\",\"prompt_file\":\"/tmp/rt-v13/p1/$l.md\"}" >/dev/null; done
mkdir -p $T/p1/review-run/c1
print "findings...\nVERDICT: FIX-FIRST (2 must-fix)" > $T/p1/review-run/c1/claude-a1.md
print "blind findings, no verdict line at all" > $T/p1/review-run/c1/codex-blind-a1.md
print "strict findings\nVERDICT: FIX-FIRST (1 must-fix)" > $T/p1/review-run/c1/muse-a1.md
print "attack 1..5" > $T/p1/review-run/c1/grok-a1.md
check "claude verdict parsed" '"verdict": "FIX-FIRST"' "$(rt record_result "{\"run_id\":\"$RID\",\"lane\":\"claude\"}")"
OUT=$(rt record_result "{\"run_id\":\"$RID\",\"lane\":\"codex-blind\"}")
check "no verdict line is NOT a violation under consensus" '"status": "returned"' "$OUT"
check "...and says so" 'optional under the consensus rule' "$OUT"
rt record_result "{\"run_id\":\"$RID\",\"lane\":\"muse\"}" >/dev/null
rt record_result "{\"run_id\":\"$RID\",\"lane\":\"grok\"}" >/dev/null

print "== ledger + attestations + guards =="
rt ledger_add "{\"run_id\":\"$RID\",\"severity\":\"CRITICAL\",\"description\":\"pin bypasses lock\",\"lane\":\"claude\"}" >/dev/null   # F-001
rt ledger_add "{\"run_id\":\"$RID\",\"severity\":\"MAJOR\",\"description\":\"cache never populated\",\"lane\":\"codex-blind\"}" >/dev/null # F-002
rt ledger_add "{\"run_id\":\"$RID\",\"severity\":\"MAJOR\",\"description\":\"phantom bug\",\"lane\":\"muse\"}" >/dev/null # F-003
rt ledger_add "{\"run_id\":\"$RID\",\"severity\":\"MINOR\",\"description\":\"naming\",\"lane\":\"claude\"}" >/dev/null # F-004
check "self-confirm refused" 'cannot CONFIRM/REFUTE its own report' "$(rt attest "{\"run_id\":\"$RID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"CONFIRM\"}]}")"
check "REFUTE without evidence refused" 'REFUTE requires evidence' "$(rt attest "{\"run_id\":\"$RID\",\"lane\":\"codex-blind\",\"attestations\":[{\"finding_id\":\"F-003\",\"stance\":\"REFUTE\"}]}")"
check "fix attestation on unadjudicated refused" 'only ADOPTED fixes are attested' "$(rt attest "{\"run_id\":\"$RID\",\"lane\":\"codex-blind\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\"}]}")"
# cross-exam via aux task with parsed ATTEST contract
OUT=$(rt assign_task "{\"run_id\":\"$RID\",\"lane\":\"muse\",\"prompt_file\":\"/tmp/rt-v13/p1/muse.md\",\"kind\":\"attest\",\"finding_ids\":[\"F-001\",\"F-002\",\"F-004\"]}")
check "attest task assigned with contract" 'ATTEST F-NNN' "$OUT"
check "attest task does not touch lane status" '"status": "returned"' "$(rt status "{\"run_id\":\"$RID\"}" | jq '.lanes.muse')"
check "review re-assign still refused for returned lane" 'verdict shopping guard' "$(rt assign_task "{\"run_id\":\"$RID\",\"lane\":\"muse\",\"prompt_file\":\"/tmp/rt-v13/p1/muse.md\"}")"
print -- "notes...\nATTEST F-001: CONFIRM — reproduced the stale replay\nATTEST F-002: CONFIRM - cache stays empty after /edu-screen\nATTEST F-004: CANNOT-VERIFY\nATTEST F-003: CONFIRM — not in task\nATTEST F-002: BOGUS" > $T/p1/review-run/c1/muse-attest-a1.md
OUT=$(rt record_result "{\"run_id\":\"$RID\",\"lane\":\"muse\",\"kind\":\"attest\"}")
check "parsed 3 attestations" '"F-001:CONFIRM"' "$OUT"
check "out-of-task id rejected" 'not in this task'"'"'s finding_ids' "$OUT"
check "unknown stance rejected" 'unknown stance BOGUS' "$OUT"
check "manual attest by another lane" '"corroborated":true' "$(rt attest "{\"run_id\":\"$RID\",\"lane\":\"grok\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"CONFIRM\",\"evidence\":\"same\"},{\"finding_id\":\"F-003\",\"stance\":\"REFUTE\",\"evidence\":\"line 40 guards it\"}]}" | jq -c '.applied[0].consensus')"
rt attest "{\"run_id\":\"$RID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-003\",\"stance\":\"REFUTE\",\"evidence\":\"confirmed guard at line 40\"}]}" >/dev/null
check "duplicate attestation refused" 'already attested' "$(rt attest "{\"run_id\":\"$RID\",\"lane\":\"grok\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"REFUTE\",\"evidence\":\"x\"}]}")"

print "== independent re-discovery vs prompted corroboration =="
rt ledger_add "{\"run_id\":\"$RID\",\"severity\":\"MAJOR\",\"description\":\"unevidenced-confirm case\",\"lane\":\"claude\"}" >/dev/null # F-005
rt attest "{\"run_id\":\"$RID\",\"lane\":\"grok\",\"attestations\":[{\"finding_id\":\"F-005\",\"stance\":\"CONFIRM\"}]}" >/dev/null
rt ledger_add "{\"run_id\":\"$RID\",\"severity\":\"MAJOR\",\"description\":\"blind-rediscovered case\",\"lane\":\"muse\"}" >/dev/null # F-006
check "duplicate_of by same reporter refused" 'not an independent re-discovery' "$(rt ledger_add "{\"run_id\":\"$RID\",\"severity\":\"MAJOR\",\"description\":\"x\",\"lane\":\"muse\",\"duplicate_of\":\"F-006\"}")"
OUT=$(rt ledger_add "{\"run_id\":\"$RID\",\"severity\":\"MAJOR\",\"description\":\"same defect found blind\",\"lane\":\"codex-blind\",\"duplicate_of\":\"F-006\"}")
check "blind re-discovery recorded, no new finding" 'blind re-discovery recorded' "$OUT"
check "finding count unchanged by duplicate_of" '6' "$(rt get_run "{\"run_id\":\"$RID\"}" | jq '.findings|length')"

print "== apply_consensus =="
OUT=$(rt apply_consensus "{\"run_id\":\"$RID\",\"dry_run\":true}")
check "dry run adopts evidenced-confirm CRITICAL" '"F-001"' "$(print -r -- "$OUT" | jq -c .adopted)"
check "dry run adopts independently re-discovered MAJOR" '"F-006"' "$(print -r -- "$OUT" | jq -c .adopted)"
check "dry run refuses unevidenced-confirm MAJOR" 'F-005: MAJOR confirmed by grok WITHOUT evidence' "$OUT"
check "dry run invalidates double-refuted" '"F-003"' "$(print -r -- "$OUT" | jq -c .adjudicated_invalid)"
check "dry run leaves uncorroborated" 'F-004: uncorroborated' "$OUT"
check "dry run changed nothing" 'null' "$(rt get_run "{\"run_id\":\"$RID\"}" | jq -r '.findings[0].disposition')"
rt apply_consensus "{\"run_id\":\"$RID\"}" >/dev/null
check "applied: F-001 ADOPTED" 'ADOPTED' "$(rt get_run "{\"run_id\":\"$RID\"}" | jq -r '.findings[0].disposition')"
check "applied: F-003 INVALID" 'ADJUDICATED-INVALID' "$(rt get_run "{\"run_id\":\"$RID\"}" | jq -r '.findings[2].disposition')"
check "applied: F-006 ADOPTED on independent basis" 'independently re-discovered by codex-blind' "$(rt get_run "{\"run_id\":\"$RID\"}" | jq -r '.findings[5].disposition_note')"
check "F-005 left open" 'null' "$(rt get_run "{\"run_id\":\"$RID\"}" | jq -r '.findings[4].disposition')"
rt adjudicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-005\",\"disposition\":\"ADJUDICATED-INVALID\",\"note\":\"operator: no repro\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-006\",\"disposition\":\"STALE\",\"force\":true,\"note\":\"tested empirically\"}" >/dev/null

print "== consensus gate: held until fixes are attested =="
rt adjudicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-004\",\"disposition\":\"STALE\"}" >/dev/null
OUT=$(rt gate_status "{\"run_id\":\"$RID\"}")
check "gate HELD: adopted not fixed" 'adopted, fix not landed' "$OUT"
check "no ship-rule reason under consensus" '' "$(print -r -- "$OUT" | jq -r '.reasons[]' | grep -c 'ship rule not met' | sed 's/^0$//')"
check "calibration warning present (declared 0 SHIP)" 'calibration: declared verdicts' "$OUT"

print "== propose + self-preference guard =="
check "propose on non-ADOPTED refused" 'only ADOPTED findings get a proposed fix' "$(rt assign_task "{\"run_id\":\"$RID\",\"lane\":\"grok\",\"prompt_file\":\"/tmp/rt-v13/p1/grok.md\",\"kind\":\"propose\",\"finding_ids\":[\"F-003\"]}")"
rt assign_task "{\"run_id\":\"$RID\",\"lane\":\"grok\",\"prompt_file\":\"/tmp/rt-v13/p1/grok.md\",\"kind\":\"propose\",\"finding_ids\":[\"F-001\",\"F-002\"]}" >/dev/null
check "next_cycle refuses with aux in flight" 'aux tasks still in flight' "$(rt next_cycle "{\"run_id\":\"$RID\"}")"
print -r -- "--- a/x\n+++ b/x\n-bad\n+good" > $T/p1/review-run/c1/grok-propose-a1.md   # -r -- : a leading '---' is otherwise eaten as print options
check "proposal recorded" '"F-001"' "$(rt record_result "{\"run_id\":\"$RID\",\"lane\":\"grok\",\"kind\":\"propose\"}" | jq -c .applied)"
rt adjudicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"cycle_fixed\":2,\"force\":true,\"note\":\"grok patch applied for c2\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-002\",\"disposition\":\"ADOPTED\",\"cycle_fixed\":2,\"force\":true,\"note\":\"applied\"}" >/dev/null
check "proposer cannot attest own fix" 'self-preference guard' "$(rt attest "{\"run_id\":\"$RID\",\"lane\":\"grok\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\"}]}")"

print "== cycle 2: fresh-eyes lane, fix attestations, snapshots, gate OPEN =="
OUT=$(rt next_cycle "{\"run_id\":\"$RID\",\"snapshot\":\"abc123\"}")
check "cycle 2" '"cycle": 2' "$OUT"
check "convergence recorded" '"new_must_fix_findings": 5' "$OUT"
check "add_lane rejects duplicate" 'already exists' "$(rt add_lane "{\"run_id\":\"$RID\",\"lane\":\"claude\"}")"
check "add_lane fresh discover" '"role": "discover"' "$(rt add_lane "{\"run_id\":\"$RID\",\"lane\":\"claude-fresh\",\"role\":\"discover\"}")"
check "gate HELD: fixed but not attested" 'no FIXED attestation yet' "$(rt gate_status "{\"run_id\":\"$RID\"}")"
rt attest "{\"run_id\":\"$RID\",\"lane\":\"muse\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"PARTIAL\",\"evidence\":\"lock ok, cache still stale\"}]}" >/dev/null
check "gate HELD: PARTIAL fix" 'fix PARTIAL per muse' "$(rt gate_status "{\"run_id\":\"$RID\"}")"
# fresh run of attestations: force-replace muse's PARTIAL after the follow-up fix
rt attest "{\"run_id\":\"$RID\",\"lane\":\"muse\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"follow-up landed\"}],\"force\":true}" >/dev/null
# claude attests F-002 on a STALE snapshot -> gate warns; then re-attests on the right one
rt attest "{\"run_id\":\"$RID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-002\",\"stance\":\"FIXED\",\"snapshot\":\"old999\"}]}" >/dev/null
check "stale-revision warning for a MAJOR fixed this cycle" 'F-002(FIXED on old999, gated revision is abc123)' "$(rt gate_status "{\"run_id\":\"$RID\"}")"
rt attest "{\"run_id\":\"$RID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-002\",\"stance\":\"FIXED\"}],\"force\":true}" >/dev/null
check "attestation defaults to cycle snapshot" 'abc123' "$(rt get_run "{\"run_id\":\"$RID\"}" | jq -r '.findings[1].attestations[-1].snapshot')"
# voting lanes must be final in c2: record returns for all five
for l in claude codex-blind muse grok claude-fresh; do print "p2 $l" > $T/p1/$l-c2.md; rt assign_task "{\"run_id\":\"$RID\",\"lane\":\"$l\",\"prompt_file\":\"/tmp/rt-v13/p1/$l-c2.md\"}" >/dev/null; done
mkdir -p $T/p1/review-run/c2
for l in claude codex-blind muse claude-fresh; do print "verified\nVERDICT: SHIP" > $T/p1/review-run/c2/$l-a1.md; rt record_result "{\"run_id\":\"$RID\",\"lane\":\"$l\"}" >/dev/null; done
print "attacks" > $T/p1/review-run/c2/grok-a1.md; rt record_result "{\"run_id\":\"$RID\",\"lane\":\"grok\"}" >/dev/null
OUT=$(rt gate_status "{\"run_id\":\"$RID\"}")
check "gate OPEN" '"gate": "OPEN"' "$OUT"
check "gate evaluation carries rule" '"gate_rule": "consensus"' "$OUT"

print "== lane_stats =="
OUT=$(rt lane_stats "{\"run_id\":\"$RID\"}")
check "no field named precision (acceptance rate, not truth)" '0' "$(print -r -- "$OUT" | jq '[.lanes[] | keys[] | select(test("precision"))] | length')"
check "claude acceptance 0.5 (F-001 adopted, F-005 invalid, F-004 stale ignored)" '0.5' "$(print -r -- "$OUT" | jq -r '.lanes.claude.acceptance_rate_all')"
check "muse acceptance 0 (F-003 invalid, F-006 stale)" '0' "$(print -r -- "$OUT" | jq -r '.lanes.muse.acceptance_rate_all')"
check "muse independently rediscovered 1" '1' "$(print -r -- "$OUT" | jq -r '.lanes.muse.findings.independently_rediscovered')"
check "grok attestation agreement (F-005 confirm overturned)" '0.667' "$(print -r -- "$OUT" | jq -r '.lanes.grok.attestation_agreement')"
check "note says NOT precision" 'NOT precision' "$OUT"
check "all_runs pools by base" '"claude"' "$(rt lane_stats '{"all_runs":true}' | jq -c '.lanes | keys')"
# implementation runs keep lanes as an array: all_runs used to report them as bogus lanes "0".."N"
mkdir -p $T/impl1 $T/impl2
print -r -- '{"kind":"implement","run_id":"i-fake1","lanes":[{"id":"L1"},{"id":"L2"}],"findings":[]}' > $T/impl1/tracker.json
print -r -- '{"run_id":"i-fake2","lanes":[{"id":"L1"}],"findings":[]}' > $T/impl2/tracker.json
jq --arg p1 "$T/impl1/tracker.json" --arg p2 "$T/impl2/tracker.json" '. + {"i-fake1": {name:"impl", mode:"implement", kind:"implement", base_dir:"/tmp/rt-v13/impl1", state_path:$p1, created_at:"2026-11-01T00:00:00.000Z", status:"open"}, "i-fake2": {name:"impl2", mode:"implement", base_dir:"/tmp/rt-v13/impl2", state_path:$p2, created_at:"2026-11-01T00:00:00.000Z", status:"open"}}' $T/runs-index.json > $T/idx.tmp && mv $T/idx.tmp $T/runs-index.json
OUT=$(rt lane_stats '{"all_runs":true}')
checknot "all_runs ignores implementation runs (no numeric lanes)" '"0"' "$(print -r -- "$OUT" | jq -c '.lanes | keys')"
check "…by index kind and by an array of lanes" '2' "$(print -r -- "$OUT" | jq -r .implementation_runs_ignored)"
check "…and does not report them as unreadable" '[]' "$(print -r -- "$OUT" | jq -c .skipped_runs)"

print "== legacy verdict rule still exact =="
OUT=$(rt create_run '{"name":"legacy","lanes":["claude","codex"],"base_dir":"/tmp/rt-v13/p2","gate_rule":"verdict"}')
R2=$(print -r -- "$OUT" | jq -r .run_id)
for l in claude codex; do print "p $l" > $T/p2/$l.md; rt assign_task "{\"run_id\":\"$R2\",\"lane\":\"$l\",\"prompt_file\":\"/tmp/rt-v13/p2/$l.md\"}" >/dev/null; done
mkdir -p $T/p2/review-run/c1
print "no verdict line here" > $T/p2/review-run/c1/claude-a1.md
check "verdict rule: missing verdict line = violated" '"status": "violated"' "$(rt record_result "{\"run_id\":\"$R2\",\"lane\":\"claude\"}")"
print "ok\nVERDICT: SHIP" > $T/p2/review-run/c1/codex-a1.md
rt record_result "{\"run_id\":\"$R2\",\"lane\":\"codex\"}" >/dev/null
rt abandon_lane "{\"run_id\":\"$R2\",\"lane\":\"claude\"}" >/dev/null
OUT=$(rt gate_status "{\"run_id\":\"$R2\"}")
check "verdict rule gate OPEN on 1/1 SHIP" '"gate": "OPEN"' "$OUT"
check "verdict rule low-quorum warning" 'low-quorum' "$OUT"

print "== migration of a real pre-1.3 tracker (read-only copy) =="
if [[ -r "$LEGACY" ]]; then
  cp "$LEGACY" $T/legacy/review-run/tracker.json
  LID=$(jq -r .run_id $T/legacy/review-run/tracker.json)
  BEFORE=$(jq -c '{c:.cycle,f:(.findings|length),l:(.lanes|keys),d:[.findings[].disposition]}' $T/legacy/review-run/tracker.json)
  # seed the index entry so loadRun resolves it
  jq --arg id "$LID" --arg p "$T/legacy/review-run/tracker.json" '. + {($id): {name:"legacy", mode:"adversary", base_dir:"/tmp/rt-v13/legacy", state_path:$p, created_at:"2026-10-15T00:00:00.000Z", status:"open"}}' $T/runs-index.json > $T/idx.tmp && mv $T/idx.tmp $T/runs-index.json
  OUT=$(rt status "{\"run_id\":\"$LID\"}")
  check "legacy run loads" "$LID" "$OUT"
  check "legacy run migrates to verdict rule" '"gate_rule": "verdict"' "$OUT"
  G=$(rt gate_status "{\"run_id\":\"$LID\"}")
  check "legacy gate evaluates under the ship rule" '>=2/3 SHIP among voting lanes' "$G"
  AFTER=$(jq -c '{c:.cycle,f:(.findings|length),l:(.lanes|keys),d:[.findings[].disposition]}' $T/legacy/review-run/tracker.json)
  check "migration lossless (cycle/findings/lanes/dispositions)" "$BEFORE" "$AFTER"
  check "legacy lanes keep role name" 'adversary' "$(jq -r '.lanes.claude.role' $T/legacy/review-run/tracker.json)"
else
  print "SKIP: legacy tracker not readable at $LEGACY"
fi

print "== attest tool closes the lane's in-flight attest task once it covers every finding =="
ARID=$(rt create_run '{"name":"slot","lanes":["claude","muse","grok"],"base_dir":"/tmp/rt-v13/p3"}' | jq -r .run_id)
mkdir -p $T/p3; print "attest prompt" > $T/p3/grok.md
rt ledger_add "{\"run_id\":\"$ARID\",\"severity\":\"MAJOR\",\"description\":\"a\",\"lane\":\"claude\"}" >/dev/null # F-001
rt ledger_add "{\"run_id\":\"$ARID\",\"severity\":\"MINOR\",\"description\":\"b\",\"lane\":\"muse\"}" >/dev/null   # F-002
AT() { rt attest "{\"run_id\":\"$ARID\",\"lane\":\"grok\",\"attestations\":$1}"; }
TASK() { rt assign_task "{\"run_id\":\"$ARID\",\"lane\":\"grok\",\"prompt_file\":\"/tmp/rt-v13/p3/grok.md\",\"kind\":\"attest\",\"finding_ids\":$1}"; }
check "attest task assigned" 'ATTEST F-NNN' "$(TASK '["F-001","F-002"]')"
OUT=$(AT '[{"finding_id":"F-001","stance":"CONFIRM","evidence":"repro"}]')
check "partial coverage keeps the task open, lists what is left" '"remaining":["F-002"]' "$(print -r -- "$OUT" | jq -c .attest_task_open)"
OUT=$(TASK '["F-002"]')
check "a second attest task runs alongside, with its own id" '"task_id": "A-002"' "$OUT"
print "ATTEST F-002: CANNOT-VERIFY — no access" > $(print -r -- "$OUT" | jq -r .output_file)
check "with two open, record_result needs task_id" 'pass task_id' "$(rt record_result "{\"run_id\":\"$ARID\",\"lane\":\"grok\",\"kind\":\"attest\"}")"
REC=$(rt record_result "{\"run_id\":\"$ARID\",\"lane\":\"grok\",\"kind\":\"attest\",\"task_id\":\"A-002\"}" | jq -c '{applied,also_closed}')
check "recording A-002 by id applies its attestation" '"F-002:CANNOT-VERIFY"' "$REC"
check "…and closes A-001 too: its findings are now all attested this cycle" '"also_closed":["A-001"]' "$(rt get_run "{\"run_id\":\"$ARID\"}" >/dev/null; print -r -- "$REC")"
check "nothing left in flight" 'null' "$(rt status "{\"run_id\":\"$ARID\"}" | jq -c '.lanes.grok.aux_in_flight')"
check "closed task kept as a result, not abandoned" '{"closed_by":"attest","abandoned":null,"applied":["F-001:CONFIRM","F-002:CANNOT-VERIFY"]}' "$(rt get_run "{\"run_id\":\"$ARID\"}" | jq -c '.lanes.grok.aux_results[-1] | {closed_by,abandoned,applied}')"
check "next attest task needs no force (the bug)" 'ATTEST F-NNN' "$(TASK '["F-001"]')"
checknot "no forced re-assignment logged" 're-assigned by force' "$(rt get_run "{\"run_id\":\"$ARID\"}" | jq -r '.events[].what')"
OUT=$(AT '[{"finding_id":"F-001","stance":"REFUTE","evidence":"guarded at line 40"}]')
check "force needed to replace this cycle's attestation" 'already attested' "$OUT"
OUT=$(rt attest "{\"run_id\":\"$ARID\",\"lane\":\"grok\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"REFUTE\",\"evidence\":\"guarded at line 40\"}],\"force\":true}")
check "forced replacement counts as coverage (latest stance)" '["F-001:REFUTE"]' "$(print -r -- "$OUT" | jq -c .attest_task_closed)"
check "record_result after closure explains why" 'already closed by the attest tool' "$(rt record_result "{\"run_id\":\"$ARID\",\"lane\":\"grok\",\"kind\":\"attest\"}")"
check "attest without a task in flight reports nothing extra" 'null null' "$(rt attest "{\"run_id\":\"$ARID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-002\",\"stance\":\"CONFIRM\"}]}" | jq -r '"\(.attest_task_closed) \(.attest_task_open)"')"

print "== stderr must be clean =="
check "no server stderr" '0' "$(grep -vc '^$' $T/stderr.log 2>/dev/null || echo 0)"

print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
