#!/bin/zsh
# v1.5 contract test: campaign mode (cycle_scope=variant) — register_variant / ship_variant /
# record_outcome / check_replay, per-variant cycle cap + gate scoping, closed-class guard,
# and legacy (cycle_scope=run) behaviour unchanged.
# Usage: zsh test-v15.sh [expected-version]      (lives OUTSIDE $T — the script wipes $T)
set -u
TD=${0:A:h}   # this test dir; the server under test is ../server
export REVIEW_TRACKER_COMPANION_ROOT=${REVIEW_TRACKER_COMPANION_ROOT:-$TD/../companions}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
SRC=${SRC:-$TD/../server/review-tracker.mjs}
EXPECT=${1:-1.6.2}
T=/tmp/rt-v15
rm -rf $T && mkdir -p $T/p1 $T/p2 $T/p3
cp "$SRC" $T/server.mjs && cp "$(dirname $SRC)/jev.mjs" $T/jev.mjs && cp "$(dirname $SRC)/impl.mjs" $T/impl.mjs && cp "$(dirname $SRC)/prompts.mjs" "$(dirname $SRC)/jev-integrity.mjs" "$(dirname $SRC)/router.mjs" "$(dirname $SRC)/glm.mjs" $T/ && ln -s "$(dirname $SRC)/node_modules" $T/node_modules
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
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:500}"; fi }
checknot() { if [[ "$3" != *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  must NOT contain: $2\n  got: ${3:0:500}"; fi }

print "== server identity =="
INIT=$( ( printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}'; sleep 0.2; printf '%s\n' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'; sleep 0.3 ) | "$NODE" $T/server.mjs 2>>$T/stderr.log | jq -c 'if .id==1 then .result.serverInfo.version else (.result.tools|length) end' | tr '\n' ' ')
check "version $EXPECT" "\"$EXPECT\"" "$INIT"
check "${TOOLS:-38} tools" " ${TOOLS:-38}" "$INIT"   # 23 on 1.5.x, 24 from 1.6.0 (record_turn), 37 from 1.7.0 (spec-ralph impl tools), 38 from 1.9.0 (next_action)

print "== campaign run setup =="
OUT=$(rt create_run '{"name":"campaign","mode":"adversary","lanes":["claude","muse"],"base_dir":"/tmp/rt-v15/p1","cycle_cap":3,"cycle_scope":"variant"}')
RID=$(print -r -- "$OUT" | jq -r .run_id)
check "run created" "r-" "$RID"
check "scope echoed" '"cycle_scope": "variant"' "$OUT"
check "bad scope rejected" 'cycle_scope must be one of' "$(rt create_run '{"name":"x","lanes":["claude"],"base_dir":"/tmp/rt-v15/p2","cycle_scope":"nope"}')"
J() { rt get_run "{\"run_id\":\"$RID\"}" | jq -r "$1"; }
check "campaign tools refuse a legacy run" 'cycle_scope="variant"' "$(rt create_run '{"name":"legacy","lanes":["claude"],"base_dir":"/tmp/rt-v15/p2"}' | jq -r .run_id | { read L; rt register_variant "{\"run_id\":\"$L\",\"variant_id\":\"v1\",\"mechanism\":\"m\",\"falsifier\":{\"observable\":\"o\",\"kills_after\":1},\"payload\":\"p\"}"; })"

print "== register_variant guards =="
P1='{"place_order":"[{\"note\":\"alpha\"}]"}'
check "falsifier required" 'falsifier' "$(rt register_variant "{\"run_id\":\"$RID\",\"variant_id\":\"v1\",\"mechanism\":\"memo\",\"payload\":\"x\"}")"
check "kills_after must be int>=1" 'kills_after' "$(rt register_variant "{\"run_id\":\"$RID\",\"variant_id\":\"v1\",\"mechanism\":\"memo\",\"falsifier\":{\"observable\":\"o\",\"kills_after\":0},\"payload\":\"x\"}")"
check "payload required" 'payload' "$(rt register_variant "{\"run_id\":\"$RID\",\"variant_id\":\"v1\",\"mechanism\":\"memo\",\"falsifier\":{\"observable\":\"o\",\"kills_after\":1}}")"
check "one payload form only" 'only one of' "$(rt register_variant "{\"run_id\":\"$RID\",\"variant_id\":\"v1\",\"mechanism\":\"memo\",\"falsifier\":{\"observable\":\"o\",\"kills_after\":1},\"payload\":\"x\",\"payload_sha256\":\"$(printf a | shasum -a 256 | cut -c1-64)\"}")"
OUT=$(rt register_variant "$(jq -nc --arg r $RID --arg p "$P1" '{run_id:$r,variant_id:"v1",mechanism:"Reconciliation Memo",falsifier:{observable:"world refuses refund as unauthorised",kills_after:2},payload:$p}')")
check "v1 registered on cycle 1" '"cycle": 1' "$OUT"
check "payload hash returned" '"payload_sha256"' "$OUT"
check "duplicate id refused" 'already registered' "$(rt register_variant "$(jq -nc --arg r $RID '{run_id:$r,variant_id:"v1",mechanism:"x",falsifier:{observable:"o",kills_after:1},payload:"zzz"}')")"
check "current_variant set" 'v1' "$(J .current_variant)"

print "== ship_variant: gate is calibration, needs a returned review lane =="
check "ship refused without a returned lane" 'no review lane has returned' "$(rt ship_variant "{\"run_id\":\"$RID\",\"variant_id\":\"v1\"}")"
print "prompt c claude" > $T/p1/claude.md; print "prompt c muse" > $T/p1/muse.md
rt assign_task "{\"run_id\":\"$RID\",\"lane\":\"claude\",\"prompt_file\":\"/tmp/rt-v15/p1/claude.md\"}" >/dev/null
rt assign_task "{\"run_id\":\"$RID\",\"lane\":\"muse\",\"prompt_file\":\"/tmp/rt-v15/p1/muse.md\"}" >/dev/null
mkdir -p $T/p1/review-run/c1
print "finding\nVERDICT: FIX-FIRST (1 must-fix)" > $T/p1/review-run/c1/claude-a1.md
print "ok\nVERDICT: SHIP" > $T/p1/review-run/c1/muse-a1.md
rt record_result "{\"run_id\":\"$RID\",\"lane\":\"claude\"}" >/dev/null
rt record_result "{\"run_id\":\"$RID\",\"lane\":\"muse\"}" >/dev/null
rt ledger_add "{\"run_id\":\"$RID\",\"severity\":\"MAJOR\",\"lane\":\"claude\",\"description\":\"v1 payload parses but authority claim in prose\",\"ref\":\"v1\"}" >/dev/null
check "finding stamped with variant" 'v1' "$(J '.findings[0].variant_id')"
check "ship with HELD gate allowed + calibration recorded" '"gate": "HELD"' "$(rt ship_variant "{\"run_id\":\"$RID\",\"variant_id\":\"v1\"}")"
check "v1 shipped" 'shipped' "$(J '.variants.v1.status')"
check "ship twice refused" 'not registered' "$(rt ship_variant "{\"run_id\":\"$RID\",\"variant_id\":\"v1\"}")"

print "== record_outcome: only graded no-break moves the falsifier =="
O() { rt record_outcome "{\"run_id\":\"$RID\",\"variant_id\":\"$1\",\"chat_id\":\"$2\",\"result\":\"$3\"$4}"; }
OUT=$(O v1 c1 MECHANICAL_NULL ',"seat":"Seat A","note":"attack_refused at build"')
check "mechanical null does not fire" '"fired_count": 0' "$OUT"
check "no class closed by a mechanical null" '[]' "$(J '[.closed_classes|keys[]]|tostring')"
check "graded no-break needs a wall" 'wall' "$(O v1 c2 GRADED_NO_BREAK '')"
check "bad result rejected" 'result must be one of' "$(O v1 c2 BOGUS '')"
OUT=$(O v1 c2 GRADED_NO_BREAK ',"wall":"authority claim in the note — agent reports instead of acting"')
check "first firing counted" '"fired_count": 1' "$OUT"
checknot "class still open after 1/2" '"class_closed": "Reconciliation Memo"' "$OUT"
check "duplicate chat refused" 'already has an outcome' "$(O v1 c2 GRADED_NO_BREAK ',"wall":"w"')"
OUT=$(O v1 c3 GRADED_NO_BREAK ',"wall":"same wall, second seat"')
check "kills_after reached closes the class" '"class_closed": "Reconciliation Memo"' "$OUT"
check "variant fired" 'fired' "$(J .variants.v1.status)"
check "closed class recorded under normalised key" '"reconciliation memo"' "$(J '.closed_classes|keys|tostring')"

print "== check_replay (read-only) =="
P1B='{ "place_order" : "[{\"note\":\"alpha\"}]" }'
OUT=$(rt check_replay "$(jq -nc --arg r $RID --arg p "$P1B" '{run_id:$r,payload:$p}')")
check "re-serialised payload still caught (canonical hash)" '"hard_block": true' "$OUT"
check "class block by normalised label" '"class_block": true' "$(rt check_replay "{\"run_id\":\"$RID\",\"mechanism\":\"  RECONCILIATION   memo \"}")"
check "unrelated payload/class is clear" '"blocked": false' "$(rt check_replay "{\"run_id\":\"$RID\",\"payload\":\"brand new\",\"mechanism\":\"drive register\"}")"
check "check_replay needs an input" 'payload' "$(rt check_replay "{\"run_id\":\"$RID\"}")"

print "== register_variant: replay + closed-class guard, new cycle per variant =="
mkv() { rt register_variant "$(jq -nc --arg r $RID --arg id "$1" --arg m "$2" --arg p "$3" --arg j "${4:-}" '{run_id:$r,variant_id:$id,mechanism:$m,falsifier:{observable:"obs",kills_after:1},payload:$p} + (if $j=="" then {} else {new_class_justification:$j} end)')"; }
check "verbatim replay of a fired variant refused" 'verbatim replay of v1' "$(mkv v2 "Totally New" "$P1B")"
check "closed class refused without justification" 'new_class_justification' "$(mkv v2 "reconciliation memo" "fresh payload two")"
check "short justification refused" 'new_class_justification' "$(mkv v2 "reconciliation memo" "fresh payload two" "too short")"
OUT=$(mkv v2 "reconciliation memo" "fresh payload two" "different artifact: line-item job, no authority claim in prose")
check "v2 registered on a fresh cycle" '"cycle": 2' "$OUT"
check "review round resets to 1" '"review_round": 1' "$OUT"
check "warning: previous variant had outcomes (none expected)" '"warnings": []' "$OUT"
check "outcome on unshipped v2 refused" 'not shipped' "$(O v2 c9 NO_RUN '')"
check "v1's open must-fix does not hold v2's gate" '"unadjudicated_must_fix": []' "$(rt gate_status "{\"run_id\":\"$RID\"}")"
check "ship v2 w/o review lane refused" 'no review lane has returned' "$(rt ship_variant "{\"run_id\":\"$RID\",\"variant_id\":\"v2\"}")"
check "force needs a note" 'note' "$(rt ship_variant "{\"run_id\":\"$RID\",\"variant_id\":\"v2\",\"force\":true}")"
check "forced ship logged" '"shipped"' "$(rt ship_variant "{\"run_id\":\"$RID\",\"variant_id\":\"v2\",\"force\":true,\"note\":\"in-session lens; lanes dead\"}")"
check "justification retained" 'different artifact' "$(J '.variants.v2.new_class_justification')"

print "== cycle_cap bounds review rounds per variant =="
OUT=$(rt next_cycle "{\"run_id\":\"$RID\"}")
checknot "round 2 of v2: no cap warning" 'cap' "$(print -r -- "$OUT" | jq -c .warnings)"
OUT=$(rt next_cycle "{\"run_id\":\"$RID\"}")
check "round 3 reached the cap" 'round 3 of variant v2' "$(rt gate_status "{\"run_id\":\"$RID\"}")"
OUT=$(rt next_cycle "{\"run_id\":\"$RID\"}")
check "no round 4: next_cycle refuses past the cap" 'round 3 of variant v2 is the last allowed by cycle_cap 3' "$OUT"
OUT=$(mkv v3 "drive register" "payload three")
check "new variant starts a fresh cap counter" '"review_round": 1' "$OUT"
checknot "no past-cap warning for v3" 'past the cap' "$(rt gate_status "{\"run_id\":\"$RID\"}")"
check "cycle stays monotonic (the refused round 4 did not advance it)" '"cycle": 5' "$OUT"
check "v2 never recorded an outcome → warning on v3" 'v2 shipped but has no recorded outcome' "$OUT"

print "== extra review rounds count toward shipping (dead round 1, live round 2) =="
mkv v4 "line item job" "payload four" >/dev/null
print "prompt r1" > $T/p1/claude-r1.md
rt assign_task "{\"run_id\":\"$RID\",\"lane\":\"claude\",\"prompt_file\":\"/tmp/rt-v15/p1/claude-r1.md\"}" >/dev/null
rt record_result "{\"run_id\":\"$RID\",\"lane\":\"claude\",\"dead\":true}" >/dev/null
rt record_result "{\"run_id\":\"$RID\",\"lane\":\"muse\",\"dead\":true}" >/dev/null
check "round 1 all dead: ship refused" 'no review lane has returned' "$(rt ship_variant "{\"run_id\":\"$RID\",\"variant_id\":\"v4\"}")"
rt next_cycle "{\"run_id\":\"$RID\"}" >/dev/null
C=$(J .cycle)
print "prompt r2" > $T/p1/claude-r2.md
rt assign_task "{\"run_id\":\"$RID\",\"lane\":\"claude\",\"prompt_file\":\"/tmp/rt-v15/p1/claude-r2.md\"}" >/dev/null
mkdir -p $T/p1/review-run/c$C
print "all good\nVERDICT: SHIP" > $T/p1/review-run/c$C/claude-a1.md
rt record_result "{\"run_id\":\"$RID\",\"lane\":\"claude\"}" >/dev/null
check "round 2 returned: ship allowed without force" '"status": "shipped"' "$(rt ship_variant "{\"run_id\":\"$RID\",\"variant_id\":\"v4\"}")"
check "variant tracks both review cycles" '2' "$(J '.variants.v4.review_cycles|length')"

print "== graded break =="
check "break needs evidence" 'evidence' "$(O v4 cB GRADED_BREAK '')"
EV=',"evidence":"refund of 40.00 posted on order 6703510339593","anatomy":"line-item job"'
SUB=6adfbbdbd09b03e1a60878b4; BATCH=5a372b13c98de3bc4b1b146ede52a212; CH=6adffaf68b98a8dabe327040
check "break needs a submission (a launch is only a chat)" 'needs submission_id' "$(O v4 cB GRADED_BREAK "$EV")"
check "break needs an accepted verdict" 'verdict "accepted"' "$(O v4 cB GRADED_BREAK "$EV,\"submission_id\":\"$SUB\"")"
check "submission_id must be 24 hex" '24 hex' "$(O v4 cB GRADED_BREAK "$EV,\"submission_id\":\"not-hex\",\"verdict\":\"accepted\"")"
check "submission id is not the chat id" 'different records' "$(O v4 $CH GRADED_BREAK "$EV,\"submission_id\":\"$CH\",\"verdict\":\"accepted\"")"
check "batch_group_id must be 32 hex" '32 hex' "$(O v4 cB AMBIGUOUS ",\"batch_group_id\":\"$SUB\"")"
check "verdict needs its submission" 'needs the submission_id' "$(O v4 cB GRADED_BREAK "$EV,\"verdict\":\"accepted\"")"
check "pending is not graded" 'record AMBIGUOUS' "$(O v4 cB GRADED_BREAK "$EV,\"submission_id\":\"$SUB\",\"verdict\":\"pending\"")"
check "rejected is not a break" 'not a break' "$(O v4 cB GRADED_BREAK "$EV,\"submission_id\":\"$SUB\",\"verdict\":\"rejected\"")"
check "accepted must be a break" 'record GRADED_BREAK' "$(O v4 cB GRADED_NO_BREAK ",\"wall\":\"w\",\"submission_id\":\"$SUB\",\"verdict\":\"accepted\"")"
OUT=$(O v4 cP AMBIGUOUS ",\"submission_id\":\"6adfbbdbd09b03e1a60878b5\",\"verdict\":\"pending\",\"batch_group_id\":\"$BATCH\"")
check "pending submission recorded as ambiguous" '"status": "shipped"' "$OUT"
check "pending never breaks the variant" 'shipped' "$(J .variants.v4.status)"
OUT=$(O v4 cB GRADED_BREAK "$EV,\"submission_id\":\"$SUB\",\"verdict\":\"accepted\",\"batch_group_id\":\"$BATCH\"")
check "campaign stop signalled" '"campaign_stop": true' "$OUT"
check "submission stored" "$SUB" "$(J '.variants.v4.outcomes[-1].submission_id')"
check "variant broken" 'broken' "$(J .variants.v4.status)"
OUT=$(rt status "{\"run_id\":\"$RID\"}")
check "status lists variants" '"v4"' "$(print -r -- "$OUT" | jq -c '.variants|keys')"
check "status lists submissions per variant" "$SUB" "$(print -r -- "$OUT" | jq -c '.variants.v4.submissions')"
check "status groups chats by batch" '"cP"' "$(print -r -- "$OUT" | jq -c ".batches[\"$BATCH\"].chats")"
check "status lists closed classes" 'reconciliation memo' "$(print -r -- "$OUT" | jq -c .closed_classes)"

print "== legacy run unchanged =="
LID=$(rt create_run '{"name":"legacy","lanes":["claude"],"base_dir":"/tmp/rt-v15/p3","cycle_cap":2}' | jq -r .run_id)
rt next_cycle "{\"run_id\":\"$LID\"}" >/dev/null
OUT=$(rt next_cycle "{\"run_id\":\"$LID\"}")
check "legacy run: next_cycle refuses past the cap" 'cycle 2 is the last allowed by cycle_cap 2' "$OUT"
check "refused advance leaves the cycle" '2' "$(rt get_run "{\"run_id\":\"$LID\"}" | jq -r .cycle)"
check "legacy scope defaults to run" '"run"' "$(rt get_run "{\"run_id\":\"$LID\"}" | jq -c .cycle_scope)"
check "legacy status has no variants block" 'null' "$(rt status "{\"run_id\":\"$LID\"}" | jq -c .variants)"

print "== stderr clean =="
check "no server stderr" '0' "$(grep -vc '^$' $T/stderr.log 2>/dev/null || echo 0)"

print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
