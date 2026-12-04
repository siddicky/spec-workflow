#!/bin/zsh
# Live test of the guard lifecycle (guard-lifecycle P-10.6), kept OUT of run-all like tlc-live.sh: the recording script
# (skills/spec-guard/scripts/guard-record.mjs) and the maintain script (guard-maintain.mjs) with the real runner and real TLC, on a
# temp git repo holding a copy of fixtures/tlc/checkout with a Coverage.json over a covered file (src/pay.js, function charge).
# It needs Java 11+ (or docker) and the pinned tla2tools jar ($TLA2TOOLS_JAR, or ~/.cache/tlc/tla2tools-1.7.4.jar, downloaded and
# sha256-verified when absent).
#   zsh test/guard-lifecycle-live.sh                     a local java
#   FORCE_CONTAINER=1 zsh test/guard-lifecycle-live.sh   the version-pinned JRE container, through docker
# Steps, each printing `LIVE L<n> ok` when its assertions pass; the script fails unless all eleven print:
#   L1 commit-bound recording -> pass, Status guarded <today>
#   L2 --check with nothing changed -> pass, Status guarded, L1 listed superseded
#   L3 a covered edit committed -> --check -> stale (checker not run), Status guard stale
#   L4 guard-maintain.mjs report lists `changed`
#   L5 the item's head_lines set to its range at HEAD, resync exits 0; the Status still guard stale, and the known-issues file, the
#      guards file and every evidence file byte-identical to before the resync
#   L6 recording -> pass, Status guarded, L1 and L2 listed stale
#   L7 the Property.md sentence edited -> blocked, `property changed; not approved`
#   L8 --approve-property <token> -> credited pass, Status guarded
#   L9 recording without the flag -> credited pass, Status guarded <today>
#   L10 a second entry whose rule is false under Normal.cfg, with a replay that reproduces, --run-replay -> credited failed, replay
#       verdict reproduced at the bound head
#   L11 the same entry with a replay that does not reproduce -> credited failed, verdict not reproduced
# It runs the real runner only: RT_TD and RT_RUNNER (mutation overrides of the test scripts) make it refuse to start.
set -u
if [[ -n ${RT_TD:-}${RT_RUNNER:-} ]]; then print -u2 "guard-lifecycle-live: refusing to start with RT_TD or RT_RUNNER set (RT_TD=${RT_TD:-} RT_RUNNER=${RT_RUNNER:-})"; exit 2; fi
TD=${0:A:h}
SCRIPTS=$TD/../../skills/spec-guard/scripts
RECORD=$SCRIPTS/guard-record.mjs
MAINTAIN=$SCRIPTS/guard-maintain.mjs
MODEL=${TD:A}/fixtures/tlc/checkout
unset TLC_CMD TLC_FORCE_CONTAINER GUARD_RECORD_NOW
[[ ${FORCE_CONTAINER:-} == 1 ]] && export TLC_FORCE_CONTAINER=1
W=$(mktemp -d "${TMPDIR:-/tmp}/guard-lifecycle-live.XXXXXX"); trap 'rm -rf $W' EXIT

pass=0; fail=0
is() { if [[ "$3" == "$2" ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:600}"; fi }
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:600}"; fi }
starts() { if [[ "$3" == "$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want prefix: $2\n  got: ${3:0:600}"; fi }

print "== the pinned jar =="
PINNED_SHA=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
JAR=${TLA2TOOLS_JAR:-${XDG_CACHE_HOME:-$HOME/.cache}/tlc/tla2tools-1.7.4.jar}
if [[ -z ${TLA2TOOLS_JAR:-} && ! -f $JAR ]]; then   # the runner's own order: the pinned download, verified, into the cache
  mkdir -p ${JAR:h} && curl -fsSL -o $W/jar.part https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar \
    && [[ "$(shasum -a 256 $W/jar.part | awk '{print $1}')" == $PINNED_SHA ]] && mv $W/jar.part $JAR
fi
jar_sha=$(shasum -a 256 $JAR 2>/dev/null | awk '{print $1}')
is "the jar the live checks use has the pinned sha256" $PINNED_SHA "$jar_sha"

# ---- the temp repo: src/pay.js (charge, lines 3-5, one writer line inside it), the approved spec and the known-issues file ----
REPO=$W/repo; SP=$REPO/.claude/specs; EVD=$SP/live.guards.evidence; GF=$SP/live.guards.md; KF=$SP/live.known-issues.md
mkdir -p $REPO/src $SP/live.guards
gitc() { git -C $REPO -c user.name=live -c user.email=live@example.invalid -c commit.gpgsign=false -c core.hooksPath=/dev/null "$@" }
print -r -- $'// pay\n// the charge\nfunction charge(order) {\n  order.status = "charged";\n}' > $REPO/src/pay.js
print -r -- $'# Spec: live\n> Status: APPROVED by user on 2026-12-01\n\nBody.' > $SP/live.md
{ print '# Known issues: live'; print; print '| KI | From | Trigger | Signal in production | Fix if it happens | Status |'; print '|---|---|---|---|---|---|'
  for n in 1 2; do print "| KI-$n | plan F-$n | a retry after a timeout | two charges | send the key | open |"; done; } > $KF
git -C $REPO init -q -b main
gitc add -A
gitc commit -q -m base
C0=$(git -C $REPO rev-parse HEAD)

today() { date +%Y-%m-%d }
sha() { shasum -a 256 | cut -d' ' -f1 }
rj() { node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const v=Function("d","return ("+process.argv[2]+")")(d);process.stdout.write(v===undefined?"undefined":typeof v==="string"?v:JSON.stringify(v))' $1 $2 }
alias rj='noglob rj'
row() { grep "^| $1 " $KF }
status_of() { row $1 | awk -F'|' '{ s = $(NF-1); gsub(/^ +| +$/, "", s); print s }' }
section() { awk -v b="<!-- guard:${1}:begin -->" -v e="<!-- guard:${1}:end -->" '$0 == b { on = 1 } on { print } $0 == e { on = 0 }' $GF }
attempt() { ls $EVD/$1 | LC_ALL=C sort | sed -n "${2:-\$}p" }   # attempt <KI> [n]: the nth attempt dir name, the last when n is absent
res() { print -r -- $EVD/$1/$(attempt $1)/result.json }
head_of() { git -C $REPO rev-parse HEAD }
# a commit-bound recording at the repo's HEAD
rec() { local ki=$1; shift; OUT=$(node $RECORD $SP live $ki $SP/live.guards/$ki --commit $(head_of) "$@" 2>&1); RC=$?; print -r -- "$OUT" | sed 's/^/    /' }
snapshot() { (cd $SP && find live.known-issues.md live.guards.md live.guards.evidence -type f | LC_ALL=C sort | xargs cksum 2>&1) }
LIVE_OK=()
fails_before=0
scn_start() { fails_before=$fail; print "== $1 ==" }
scn_end() { if [[ $fail -eq $fails_before ]]; then print "LIVE $1 ok"; LIVE_OK+=($1); else print "LIVE $1 FAILED"; fi }

# a model dir: the checkout fixture plus a Coverage.json over charge synced at $1 (and, as $2, the replay JSON or nothing)
coverage() {
  local replay=${2:-}
  print -r -- "{\"schema_version\":1,\"repos\":{\"repo\":{\"synced\":\"$1\"}},\"items\":[{\"repo\":\"repo\",\"path\":\"src/pay.js\",\"symbol\":\"charge\",\"definition\":\"^function charge\\\\(\",\"lines\":[3,5]}],\"writers\":[{\"repo\":\"repo\",\"pattern\":\"\\\\.status = \",\"label\":\"the order status\"}]${replay:+,\"replay\":$replay}}"
}
mkdir -p $SP/live.guards/KI-1; cp $MODEL/* $SP/live.guards/KI-1/
coverage $C0 > $SP/live.guards/KI-1/Coverage.json

scn_start L1
rec KI-1
is "L1: exit 0" 0 $RC
is "L1: outcome pass" pass "$(rj $(res KI-1) d.outcome)"
is "L1: bound by commit" commit "$(rj $(res KI-1) d.bound_by)"
is "L1: the checker is pinned" true "$(rj $(res KI-1) d.checker.pinned)"
is "L1: the covered item is current" null "$(rj $(res KI-1) d.coverage.items[0].drift)"
is "L1: Status guarded <today>" "guarded $(today)" "$(status_of KI-1)"
check "L1: the section lists the coverage" "  - repo src/pay.js:3 charge current" "$(section KI-1)"
L1=$(attempt KI-1)
scn_end L1

scn_start L2
rec KI-1 --check
is "L2: exit 0" 0 $RC
is "L2: outcome pass" pass "$(rj $(res KI-1) d.outcome)"
is "L2: Status guarded <today>" "guarded $(today)" "$(status_of KI-1)"
check "L2: L1 listed superseded" "  - $L1 pass superseded" "$(section KI-1)"
L2=$(attempt KI-1)
scn_end L2

scn_start L3
print -r -- $'// pay\n// the charge\nfunction charge(order) {\n  order.status = "billed";\n}' > $REPO/src/pay.js
gitc commit -q -am "covered edit"
rec KI-1 --check
is "L3: exit 4" 4 $RC
check "L3: stdout says stale" "guard-record: KI-1 stale; " "$OUT"
is "L3: outcome stale" stale "$(rj $(res KI-1) d.outcome)"
is "L3: the reason names the changed item" "covered code changed: changed charge src/pay.js:3" "$(rj $(res KI-1) d.reason)"
is "L3: the checker was not run (no tlc/ dir)" "result.json" "$(ls $EVD/KI-1/$(attempt KI-1))"
starts "L3: Status guard stale" "guard stale $(today) (last pass " "$(status_of KI-1)"
check "L3: the section's current result is stale" "- Current result: stale" "$(section KI-1)"
scn_end L3

scn_start L4
REP=$(node $MAINTAIN report $SP/live.guards/KI-1 2>&1); RRC=$?
print -r -- "$REP" | sed 's/^/    /'
is "L4: report exits 1" 1 $RRC
check "L4: report lists changed" "changed charge src/pay.js:3" "$REP"
scn_end L4

scn_start L5
node -e 'const fs=require("fs"),f=process.argv[1],c=JSON.parse(fs.readFileSync(f,"utf8"));c.items[0].head_lines=[3,5];fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")' $SP/live.guards/KI-1/Coverage.json
before=$(snapshot)
RS=$(node $MAINTAIN resync $SP/live.guards/KI-1 2>&1); RSC=$?
print -r -- "$RS" | sed 's/^/    /'
is "L5: resync exits 0" 0 $RSC
is "L5: resync names the new synced commit" "resynced repo ${C0[1,8]} -> $(head_of | cut -c1-8)" "$RS"
is "L5: Coverage.json is synced at HEAD" "$(head_of)" "$(rj $SP/live.guards/KI-1/Coverage.json d.repos.repo.synced)"
starts "L5: the Status still starts guard stale" "guard stale " "$(status_of KI-1)"
is "L5: the known-issues file, the guards file and every evidence file are byte-identical" "$before" "$(snapshot)"
scn_end L5

scn_start L6
rec KI-1 --check
is "L6: exit 0" 0 $RC
is "L6: outcome pass" pass "$(rj $(res KI-1) d.outcome)"
is "L6: Status guarded <today>" "guarded $(today)" "$(status_of KI-1)"
check "L6: L1 listed stale" "  - $L1 pass stale" "$(section KI-1)"
check "L6: L2 listed stale" "  - $L2 pass stale" "$(section KI-1)"
scn_end L6

scn_start L7
sed -i.bak 's/at most one charge across all attempts/at most one charge across every attempt/' $SP/live.guards/KI-1/Property.md && rm $SP/live.guards/KI-1/Property.md.bak
# the approval token: sha256 of JSON.stringify({property: <Property.md sha256>, rules: [[name, full definition sha256], ...] by name});
# the full definition of AtMostOneCharge is its one line (the blank line and the comment before the next definition are dropped)
TOKEN=$(node -e 'const fs=require("fs"),c=require("crypto"),h=(t)=>c.createHash("sha256").update(t).digest("hex"),d=process.argv[1];const lines=fs.readFileSync(d+"/Rules.tla","utf8").split(/\r?\n/);const def=lines.find((l)=>/^AtMostOneCharge\s*==/.test(l));process.stdout.write(h(JSON.stringify({property:h(fs.readFileSync(d+"/Property.md")),rules:[["AtMostOneCharge",h(def)]]})))' $SP/live.guards/KI-1)
rec KI-1
is "L7: exit 2" 2 $RC
is "L7: outcome blocked" blocked "$(rj $(res KI-1) d.outcome)"
starts "L7: reason property changed; not approved" "property changed; not approved (approve with --approve-property " "$(rj $(res KI-1) d.reason)"
is "L7: the reason's token is the token of the edited Property.md and rules" "$TOKEN" "$(rj $(res KI-1) d.reason | sed -n 's/^property changed; not approved (approve with --approve-property \([0-9a-f]*\))$/\1/p')"
check "L7: Status not guarded" "guard blocked" "$(status_of KI-1)"
scn_end L7

scn_start L8
rec KI-1 --approve-property $TOKEN
is "L8: exit 0" 0 $RC
is "L8: outcome pass" pass "$(rj $(res KI-1) d.outcome)"
is "L8: the checker is pinned" true "$(rj $(res KI-1) d.checker.pinned)"
is "L8: Status guarded <today>" "guarded $(today)" "$(status_of KI-1)"
scn_end L8

scn_start L9
rec KI-1
is "L9: exit 0" 0 $RC
is "L9: outcome pass" pass "$(rj $(res KI-1) d.outcome)"
is "L9: Status guarded <today>" "guarded $(today)" "$(status_of KI-1)"
scn_end L9

# KI-2: the fixture with a rule an ordinary purchase violates under the unchanged Normal.cfg, and a replay
mkdir -p $SP/live.guards/KI-2; cp $MODEL/* $SP/live.guards/KI-2/
sed -i.bak 's/^AtMostOneCharge == charges <= 1$/AtMostOneCharge == charges <= 0/' $SP/live.guards/KI-2/Rules.tla && rm $SP/live.guards/KI-2/Rules.tla.bak
BOUND=$(head_of)

scn_start L10
coverage $BOUND '{"repo":"repo","argv":["sh","-c","echo '"'"'replay: reproduced'"'"'; exit 1"]}' > $SP/live.guards/KI-2/Coverage.json
rec KI-2 --run-replay
is "L10: exit 1" 1 $RC
is "L10: outcome failed" failed "$(rj $(res KI-2) d.outcome)"
is "L10: the checker is pinned" true "$(rj $(res KI-2) d.checker.pinned)"
is "L10: replay verdict reproduced" reproduced "$(rj $(res KI-2) d.replay?.verdict)"
is "L10: replay commit is the bound head" $BOUND "$(rj $(res KI-2) d.replay?.commit)"
check "L10: the section's replay line" "  - counterexample replay: violated (reproduced at ${BOUND[1,8]})" "$(section KI-2)"
scn_end L10

scn_start L11
coverage $BOUND '{"repo":"repo","argv":["sh","-c","echo '"'"'replay: not reproduced'"'"'; exit 0"]}' > $SP/live.guards/KI-2/Coverage.json
rec KI-2 --run-replay
is "L11: exit 1" 1 $RC
is "L11: outcome failed" failed "$(rj $(res KI-2) d.outcome)"
is "L11: the checker is pinned" true "$(rj $(res KI-2) d.checker.pinned)"
is "L11: replay verdict not reproduced" "not reproduced" "$(rj $(res KI-2) d.replay?.verdict)"
check "L11: the section's replay line" "  - counterexample replay: empirically tested (no violation reproduced at ${BOUND[1,8]})" "$(section KI-2)"
scn_end L11

is "the eleven LIVE lines printed, in order" "L1 L2 L3 L4 L5 L6 L7 L8 L9 L10 L11" "${LIVE_OK[*]}"
print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
