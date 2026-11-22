#!/bin/zsh
# v1.4 contract test: Jev annotation layer (deterministic fake client — no network).
# link_duplicate guards + independence rule, merged findings leave gate/consensus/stats,
# jev_find_duplicates suggestions + cache, jev_check_evidence + evidence-hash invalidation,
# apply_consensus require_jev_evidence, gate FIXED-evidence warning, Jev-unavailable path.
# Usage: zsh test-v14.sh      (lives OUTSIDE $T — the script wipes $T)
set -u
TD=${RT_TD:-${0:A:h}}   # this test dir; the server under test is ../server
export REVIEW_TRACKER_COMPANION_ROOT=${REVIEW_TRACKER_COMPANION_ROOT:-$TD/../companions}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
SRCDIR=$TD/../server
T=/tmp/rt-v14
rm -rf $T && mkdir -p $T/p1
cp $SRCDIR/review-tracker.mjs $T/server.mjs && cp $SRCDIR/jev.mjs $T/jev.mjs && cp $SRCDIR/impl.mjs $T/impl.mjs && cp $SRCDIR/prompts.mjs $SRCDIR/jev-integrity.mjs $SRCDIR/test-paths.mjs $SRCDIR/gate-model.mjs $SRCDIR/workspace.mjs $SRCDIR/ports.mjs $SRCDIR/experiment.mjs $SRCDIR/ready-time.mjs $SRCDIR/orchestration.mjs $SRCDIR/orbstack.mjs $T/ && ln -s $SRCDIR/node_modules $T/node_modules
echo '{}' > $T/runs-index.json

call() { # call <env-prefix-args...> -- <tool> <json>
  local tool=$1 args=$2; shift 2
  ( printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}'
    sleep 0.15
    printf '%s\n' "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"$tool\",\"arguments\":$args}}"
    sleep 0.35 ) | env "$@" "$NODE" $T/server.mjs 2>>$T/stderr.log \
    | jq -r 'select(.id==2) | if .error then "JSONRPC-ERROR: \(.error.message)" elif .result.isError then "TOOL-ERROR: \(.result.content[0].text)" else .result.content[0].text end'
}
source $TD/rt-persist.zsh
REVIEW_TRACKER_JEV_FAKE=1 rt_start $T/server.mjs $T/stderr.log
trap rt_stop EXIT
functions[rt_p]=$functions[rt]
rt() { REVIEW_TRACKER_JEV_FAKE=1 rt_p "$@"; }   # the persistent server runs with the fake Jev; `call` (a process of its own) takes any other environment
pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:500}"; fi }
checknot() { if [[ "$3" != *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  must NOT contain: $2\n  got: ${3:0:500}"; fi }
J() { rt get_run "{\"run_id\":\"$RID\"}" | jq -r "$1"; }

print "== setup =="
RID=$(rt create_run '{"name":"v14","lanes":["claude",{"lane":"codex-blind","role":"discover"},"muse"],"base_dir":"/tmp/rt-v14/p1","confirmation_scope":"full"}' | jq -r .run_id)
check "run created" "r-" "$RID"
add() { rt ledger_add "{\"run_id\":\"$RID\",\"severity\":\"$1\",\"lane\":\"$2\",\"description\":\"$3\",\"ref\":\"review-tracker.mjs:$4\"}" >/dev/null; }
add CRITICAL claude     "[same:A] re-assigned dead lane still counted dead by the gate" 187      # F-001
add MAJOR    muse       "[same:A] gate reuses an earlier dead result for a re-assigned lane" 141 # F-002
add MAJOR    codex-blind "[near:B] contract violation saved as returned blocks its re-run" 454  # F-003
add MAJOR    claude     "[near:B] contract_ok false does not hold the gate" 200                 # F-004
add MINOR    muse       "cycle_cap is coerced without validation" 312                          # F-005
add NOTE     claude     "[same:A] dead lane re-assign counted dead (restated)" 189              # F-006
add MAJOR    codex-blind "[same:C] index not repointed when a run is archived" 300              # F-007 (c1)

print "== jev_find_duplicates (fake) =="
OUT=$(rt jev_find_duplicates "{\"run_id\":\"$RID\",\"min_similarity\":0}")
check "suggests F-002 duplicate of F-001" '"finding_id": "F-002"' "$(print -r -- "$OUT" | jq '.duplicates[] | select(.duplicate_of=="F-001")')"
check "possible-duplicate pair F-003/F-004 surfaced" '"F-004"' "$(print -r -- "$OUT" | jq -c '[.possible_duplicates[].finding_id]')"
check "cross-lane pair F-006/F-002 is paired" 'F-006>F-002' "$(print -r -- "$OUT" | jq -c '[.duplicates[] | "\(.finding_id)>\(.duplicate_of)"]')"
OUT2=$(rt jev_find_duplicates "{\"run_id\":\"$RID\",\"min_similarity\":0}")
check "second call served from cache" '"pairs_scored_now": 0' "$OUT2"

print "== link_duplicate guards + independence =="
OUT=$(rt link_duplicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-002\",\"duplicate_of\":\"F-001\"}")
check "same-round cross-lane merge = independent" 'independent report (lane could not have seen the original)' "$OUT"
check "same-lane merge = not corroboration" 'same lane reported it twice' "$(rt link_duplicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-006\",\"duplicate_of\":\"F-001\"}")"
check "already merged refused" 'already merged into F-001' "$(rt link_duplicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-002\",\"duplicate_of\":\"F-004\"}")"
OUT=$(rt jev_find_duplicates "{\"run_id\":\"$RID\",\"min_similarity\":0}")
OUT=$(rt status "{\"run_id\":\"$RID\"}")
G=$(rt gate_status "{\"run_id\":\"$RID\"}")
checknot "merged F-002 leaves the gate's must-fix list" '"F-002"' "$(print -r -- "$G" | jq -c .unadjudicated_must_fix)"
check "apply_consensus adopts F-001 on the independent report" 'independently re-discovered by muse' "$(rt apply_consensus "{\"run_id\":\"$RID\",\"dry_run\":true}" | jq -r '.adopted|tostring' ; J '.findings[0].id' >/dev/null; rt apply_consensus "{\"run_id\":\"$RID\"}" >/dev/null; J '.findings[0].disposition_note')"

print "== jev_check_evidence + require_jev_evidence =="
att() { rt attest "{\"run_id\":\"$RID\",\"lane\":\"$1\",\"attestations\":[{\"finding_id\":\"$2\",\"stance\":\"$3\",\"evidence\":\"$4\"}]${5:-}}" >/dev/null; }
att muse        F-003 CONFIRM "[rel:supports] [concrete] exit 0 + no verdict line, then assign_task refused: lane returned"
att claude      F-003 CONFIRM "agreed, real problem"
att muse        F-004 REFUTE  "[rel:contradicts] [concrete] [trigger] two SHIP + one violated lane: gate HELD at line 383"
att codex-blind F-004 REFUTE  "[rel:contradicts] [concrete] the module has tests"
OUT=$(rt apply_consensus "{\"run_id\":\"$RID\",\"dry_run\":true,\"require_jev_evidence\":true}")
check "unchecked attestations stay with the operator" 'not Jev-checked yet' "$OUT"
OUT=$(rt jev_check_evidence "{\"run_id\":\"$RID\"}")
check "4 attestations checked" '"checked": 4' "$OUT"
check "concrete repro judged evidenced" 'true' "$(print -r -- "$OUT" | jq -r '.results[] | select(.finding_id=="F-003" and .lane=="muse") | .evidenced')"
check "bare agreement judged not evidenced" 'false' "$(print -r -- "$OUT" | jq -r '.results[] | select(.finding_id=="F-003" and .lane=="claude") | .evidenced')"
check "refute dodging the trigger not evidenced" 'false' "$(print -r -- "$OUT" | jq -r '.results[] | select(.finding_id=="F-004" and .lane=="codex-blind") | .evidenced')"
check "raw probabilities stored on the attestation" 'supports' "$(J '.findings[2].attestations[0].jev.relation.probabilities | keys | tostring')"
OUT=$(rt apply_consensus "{\"run_id\":\"$RID\",\"dry_run\":true}")
OUT=$(rt apply_consensus "{\"run_id\":\"$RID\",\"dry_run\":true,\"require_jev_evidence\":true}")
check "with Jev: F-003 adopted on Jev-checked evidence" '"F-003"' "$(print -r -- "$OUT" | jq -c .adopted)"
check "with Jev: one passing refute is not enough for F-004" 'do not pass the Jev-checked evidence check' "$OUT"
att muse F-003 CONFIRM "rewritten evidence, no markers" ',"force":true'
check "changed evidence is unchecked again (hash invalidation)" 'not Jev-checked yet' "$(rt apply_consensus "{\"run_id\":\"$RID\",\"dry_run\":true,\"require_jev_evidence\":true}")"
rt jev_check_evidence "{\"run_id\":\"$RID\"}" >/dev/null
att muse F-003 CONFIRM "[rel:supports] [concrete] re-confirmed with the repro" ',"force":true'
rt jev_check_evidence "{\"run_id\":\"$RID\"}" >/dev/null
rt apply_consensus "{\"run_id\":\"$RID\",\"require_jev_evidence\":true}" >/dev/null
check "F-003 ADOPTED via Jev-checked evidence" 'Jev-checked evidence by muse' "$(J '.findings[2].disposition_note')"

print "== cycle 2: re-report vs blind re-discovery; FIXED-evidence warning =="
rt next_cycle "{\"run_id\":\"$RID\",\"snapshot\":\"c2snap\"}" >/dev/null
add MAJOR muse        "[same:C] archived run index still points at tracker.json" 299            # F-008 (c2, verify lane)
add MAJOR codex-blind "[same:A] re-assigned dead lane counted dead (found blind again)" 186       # F-009 (c2, discover lane)
check "cross-cycle re-report by a verify lane is NOT independent" 'not counted as independent' "$(rt link_duplicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-008\",\"duplicate_of\":\"F-007\"}")"
check "cross-cycle discover lane IS independent" 'independent report (lane could not have seen' "$(rt link_duplicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-009\",\"duplicate_of\":\"F-001\"}")"
rt adjudicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-003\",\"disposition\":\"ADOPTED\",\"cycle_fixed\":2,\"force\":true,\"note\":\"fixed in c2\"}" >/dev/null
att claude F-003 FIXED "looks fine now"
rt jev_check_evidence "{\"run_id\":\"$RID\"}" >/dev/null
check "gate warns: FIXED evidence does not show the failure resolved" 'Jev: FIXED attestations whose evidence does not show' "$(rt gate_status "{\"run_id\":\"$RID\"}")"
att claude F-003 FIXED "[fix:resolved] [concrete] re-ran exit-0/no-verdict: lane now violated, re-assign accepted" ',"force":true'
rt jev_check_evidence "{\"run_id\":\"$RID\"}" >/dev/null
checknot "warning clears with a concrete re-test" 'Jev: FIXED attestations' "$(rt gate_status "{\"run_id\":\"$RID\"}")"

print "== Jev unavailable: clean ToolError, other tools unaffected =="
mkdir -p $T/nohome
OUT=$(call jev_find_duplicates "{\"run_id\":\"$RID\",\"min_similarity\":0,\"refresh\":true}" HOME=$T/nohome TYPESAFE_API_KEY=)
check "missing key -> Jev unavailable ToolError" 'TOOL-ERROR: Jev unavailable: no TypeSafe API key' "$OUT"

print "== stderr clean =="
check "no server stderr" '0' "$(grep -vc '^$' $T/stderr.log 2>/dev/null || echo 0)"

print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
