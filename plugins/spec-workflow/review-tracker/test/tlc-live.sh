#!/bin/zsh
# Live test, kept OUT of run-all (like orbstack.mjs): the real example model (fixtures/tlc/checkout) through the real runner
# (skills/spec-guard/scripts/tlc-check.sh) with real TLC. It needs Java 11+ (or docker) and the pinned tla2tools jar
# ($TLA2TOOLS_JAR, or ~/.cache/tlc/tla2tools-1.7.4.jar, downloaded and sha256-verified when absent).
#   zsh test/tlc-live.sh                     a local java
#   FORCE_CONTAINER=1 zsh test/tlc-live.sh   the version-pinned JRE container, through docker (the first run pulls the image)
# Expects P-3.1: holds with exit 0 for the example, the model directory byte-for-byte as it was (nothing written to the repo),
# the one-argument form from a copy of the directory, two broken variants deciding the other way; the pinned-jar group of
# test-tlc-check.sh; and the guard stage's recording script (skills/spec-guard/scripts/guard-record.mjs) in eight live
# scenarios (a to h) on one git repo, each printing `LIVE <id> ok` when its assertions pass. The script fails unless all eight print.
# It runs the real runner only: RT_TD and RT_RUNNER (mutation overrides of the test scripts) make it refuse to start.
set -u
if [[ -n ${RT_TD:-}${RT_RUNNER:-} ]]; then print -u2 "tlc-live: refusing to start with RT_TD or RT_RUNNER set (RT_TD=${RT_TD:-} RT_RUNNER=${RT_RUNNER:-})"; exit 2; fi
TD=${0:A:h}
RUNNER=$TD/../../skills/spec-guard/scripts/tlc-check.sh
MODEL=${TD:A}/fixtures/tlc/checkout
unset TLC_CMD TLC_FORCE_CONTAINER
[[ ${FORCE_CONTAINER:-} == 1 ]] && export TLC_FORCE_CONTAINER=1
W=$(mktemp -d "${TMPDIR:-/tmp}/tlc-live.XXXXXX"); trap 'rm -rf $W' EXIT

pass=0; fail=0
is() { if [[ "$3" == "$2" ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:600}"; fi }
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:600}"; fi }
snapshot() { (cd $1 && find . | LC_ALL=C sort | xargs cksum 2>&1); }
gitstate() { git -C $1 status --porcelain --untracked-files=all --ignored -- . 2>&1; }

print "== the pinned jar =="
PINNED_SHA=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
JAR=${TLA2TOOLS_JAR:-${XDG_CACHE_HOME:-$HOME/.cache}/tlc/tla2tools-1.7.4.jar}
if [[ -z ${TLA2TOOLS_JAR:-} && ! -f $JAR ]]; then   # the runner's own order: the pinned download, verified, into the cache
  mkdir -p ${JAR:h} && curl -fsSL -o $W/jar.part https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar \
    && [[ "$(shasum -a 256 $W/jar.part | awk '{print $1}')" == $PINNED_SHA ]] && mv $W/jar.part $JAR
fi
jar_sha=$(shasum -a 256 $JAR 2>/dev/null | awk '{print $1}')
is "P-4.2: the jar the live checks use has the pinned sha256" $PINNED_SHA "$jar_sha"
if [[ $jar_sha == $PINNED_SHA ]]; then
  OUT=$(env -u TLC_FORCE_CONTAINER TLC_REAL_JAR=$JAR zsh $TD/test-tlc-check.sh --only pinned-jar 2>&1); RC=$?
  print -r -- "$OUT" | tail -n 4 | sed 's/^/    /'
  is "P-4.2: test-tlc-check.sh --only pinned-jar passes with that jar" 0 $RC
fi

print "== the example model, through the runner =="
before=$(snapshot $MODEL); gbefore=$(gitstate $MODEL)
OUT=$(sh $RUNNER P-3.1 $MODEL 2>&1); RC=$?
print -r -- "$OUT" | sed 's/^/    /'
is "P-3.1: holds" "P-3.1: holds" "${OUT##*$'\n'}"
is "exit 0" 0 $RC
if [[ ${FORCE_CONTAINER:-} == 1 ]]; then check "TLC ran in the container" "in container eclipse-temurin:" "$OUT"
else check "TLC ran with the local java" "with local java" "$OUT"; fi
is "the model directory is unchanged (names, sizes, checksums)" "$before" "$(snapshot $MODEL)"
if git -C $MODEL ls-files --error-unmatch Rules.tla >/dev/null 2>&1; then
  is "git status of the model directory is clean" "" "$(gitstate $MODEL)"
else   # not committed yet: the status must be exactly what it was (a states/ directory would add a line)
  is "git status of the (still untracked) model directory is as it was" "$gbefore" "$(gitstate $MODEL)"
fi
is "no states/ directory anywhere in the repo's model directory" "" "$(find $MODEL -name states -o -name '*_TTrace_*')"

print "== the one-argument form, from a copy of the directory =="
mkdir -p $W/self $W/elsewhere; cp $MODEL/* $W/self/; cp $RUNNER $W/self/tlc-check.sh
OUT=$(cd $W/elsewhere && sh $W/self/tlc-check.sh P-3.1 2>&1); RC=$?
is "tlc-check.sh P-3.1 checks the script's own directory: holds" "P-3.1: holds" "${OUT##*$'\n'}"
is "...exit 0" 0 $RC
is "...and the copy holds only the files it started with" "" "$(cd $W/self && ls -A | grep -v '^\(Broken.cfg\|Checkout.tla\|Normal.cfg\|Property.md\|Rules.tla\|tlc-check.sh\)$')"

print "== a rule that is false in the normal configuration =="
mkdir -p $W/violated; cp $MODEL/* $W/violated/; cp $MODEL/Normal.cfg $W/violated/Broken.cfg; cp $MODEL/Broken.cfg $W/violated/Normal.cfg   # the two configs trade places: one constant apart
OUT=$(sh $RUNNER P-3.1 $W/violated 2>&1); RC=$?
is "P-3.1: VIOLATED" "P-3.1: VIOLATED" "${OUT##*$'\n'}"
is "...exit 1" 1 $RC
check "...with the double charge on the path" "charges = 2" "$OUT"

print "== a model whose witness cannot happen (no retry) =="
mkdir -p $W/noretry; cp $MODEL/* $W/noretry/; sed 's/MaxAttempts = 2/MaxAttempts = 1/' $MODEL/Normal.cfg > $W/noretry/Normal.cfg
sed 's/MaxAttempts = 2/MaxAttempts = 1/' $MODEL/Broken.cfg > $W/noretry/Broken.cfg   # still one constant (UseKey) from Normal.cfg
OUT=$(sh $RUNNER P-3.1 $W/noretry 2>&1); RC=$?
check "the witness is never reached: not checked" "P-3.1: NOT CHECKED (witness never reached" "${OUT##*$'\n'}"
is "...exit 2" 2 $RC

print "== the recording script, with the real checker: eight live scenarios on one repo =="
RECORD=$TD/../../skills/spec-guard/scripts/guard-record.mjs
TWO=${TD:A}/fixtures/tlc/two-rule
REPO=$W/repo; OUTSIDE=$W/outside; SP=$REPO/.claude/specs; EVD=$SP/live.guards.evidence; GF=$SP/live.guards.md; KF=$SP/live.known-issues.md
mkdir -p $REPO/src $SP/live.guards $OUTSIDE
git -C $REPO init -q
print base > $REPO/src/app.txt
git -C $REPO add src/app.txt
git -C $REPO -c user.name=live -c user.email=live@example.invalid -c commit.gpgsign=false commit -q -m build
BUILD=$(git -C $REPO rev-parse HEAD)
print -r -- "{\"kind\":\"implement\",\"slug\":\"live\",\"status\":\"closed\",\"outcome\":\"complete\",\"repo\":\"$REPO\",\"final_head\":\"$BUILD\"}" > $OUTSIDE/tracker.json
{ print '# Known issues: live'; print; print '| KI | From | Trigger | Signal in production | Fix if it happens | Status |'; print '|---|---|---|---|---|---|'
  for n in 1 2 3 4 5 6 7 8; do print "| KI-$n | plan F-$n | a retry after a timeout | two charges | send the key | open |"; done; } > $KF
# one model dir per entry; KI-3 is listed and has none, and is never checked
for n in 1 2 4 5 7 8; do mkdir -p $SP/live.guards/KI-$n; cp $MODEL/* $SP/live.guards/KI-$n/; done
mkdir -p $SP/live.guards/KI-6; cp $TWO/* $SP/live.guards/KI-6/

today() { date +%Y-%m-%d }
sha() { shasum -a 256 | cut -d' ' -f1 }
rj() { node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const v=Function("d","return ("+process.argv[2]+")")(d);process.stdout.write(typeof v==="string"?v:JSON.stringify(v))' $1 $2 }
# the canonical model digest: sha256 of JSON.stringify of [{path, sha256}] over every file, sorted by path
alias rj='noglob rj'
digest() { node -e 'const fs=require("fs"),path=require("path"),c=require("crypto"),root=process.argv[1],out=[];const walk=r=>{for(const e of fs.readdirSync(path.join(root,r),{withFileTypes:true})){const p=r?r+"/"+e.name:e.name;if(e.isDirectory())walk(p);else out.push({path:p,sha256:c.createHash("sha256").update(fs.readFileSync(path.join(root,p))).digest("hex")})}};walk("");out.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);process.stdout.write(c.createHash("sha256").update(JSON.stringify(out)).digest("hex"))' $1 }
row() { grep "^| $1 " $KF }
status_of() { row $1 | awk -F'|' '{ s = $(NF-1); gsub(/^ +| +$/, "", s); print s }' }
blank() { sed 's/|[^|]*|[[:space:]]*$/||/' }
section() { awk -v b="<!-- guard:${1}:begin -->" -v e="<!-- guard:${1}:end -->" '$0 == b { on = 1 } on { print } $0 == e { on = 0 }' $GF }
attempt() { ls $EVD/$1 | LC_ALL=C sort | sed -n "${2:-\$}p" }   # attempt <KI> [n]: the nth attempt dir name, the last when n is absent
sentence() { grep -v '^#' $1 | grep -v '^[[:space:]]*$' | grep -v '^[A-Za-z_-]*:' | sed -n 1p }
rec() { local ki=$1; shift; OUT=$(node $RECORD $SP live $ki $SP/live.guards/$ki $OUTSIDE/tracker.json "$@" 2>&1); RC=$?; print -r -- "$OUT" | sed 's/^/    /' }
LIVE_OK=()
fails_before=0
scn_start() { fails_before=$fail }
scn_end() { if [[ $fail -eq $fails_before ]]; then print "LIVE $1 ok"; LIVE_OK+=($1); else print "LIVE $1 FAILED"; fi }

# KI-3: a section the recordings must leave alone
KI3_SECTION=$'<!-- guard:KI-3:begin -->\n## KI-3\n- Entry: KI-3\n- Current result: pass\n- Date: 2026-11-01\n<!-- guard:KI-3:end -->'
print -r -- "# Guards: live"$'\n\n'"$KI3_SECTION"$'\n' > $GF
KI3_ROW=$(row KI-3 | sha); KI3_SEC=$(section KI-3 | sha)
untouched() { is "P-9.11: after $1 KI-3's row is byte-identical" "$KI3_ROW" "$(row KI-3 | sha)"; is "P-9.11: after $1 KI-3's guards.md section is byte-identical" "$KI3_SEC" "$(section KI-3 | sha)"; }
# the picked row differs from its bytes before the recording only inside its Status cell
only_status() { is "P-9.11: $1's row differs from before only in its Status cell" "$(print -r -- $2 | blank)" "$(row $1 | blank)"; }

# the rule is false in the normal bounds: Normal.cfg takes Broken.cfg's content, and Broken.cfg takes Normal.cfg's, so they still differ in one constant
swap_cfgs() { local d=$SP/live.guards/$1; cp $d/Normal.cfg $W/cfg.keep; cp $d/Broken.cfg $d/Normal.cfg; cp $W/cfg.keep $d/Broken.cfg }

# ---- (a) the checkout model as it is
print "== (a) KI-1: the checkout model as it is"
scn_start
ROW1=$(row KI-1)
rec KI-1
A1=$(attempt KI-1); R=$EVD/KI-1/$A1/result.json; SEC=$(section KI-1)
is "P-9.1: (a) exit 0" 0 $RC
is "P-9.1: (a) Status is guarded <today>" "guarded $(today)" "$(status_of KI-1)"
check "P-9.1: (a) the section's current result is pass" "- Current result: pass" "$SEC"
check "P-9.1: (a) the section's property is the sentence in Property.md" "- Property: $(sentence $MODEL/Property.md)" "$SEC"
check "P-9.1: (a) the section's property is the example's sentence" "- Property: For one purchase, the provider records at most one charge across all attempts." "$SEC"
check "P-9.1: (a) the checks line" "- Checks: safety invariant(s) within the stated bounds; a pass does not establish liveness" "$SEC"
is "P-9.1: (a) result.json outcome" pass "$(rj $R d.outcome)"
is "P-9.1: (a) checker.pinned" true "$(rj $R d.checker.pinned)"
is "P-9.1: (a) checker.jar_sha256" $PINNED_SHA "$(rj $R d.checker.jar_sha256)"
is "P-9.1: (a) checker.tla2tools" 1.7.4 "$(rj $R d.checker.tla2tools)"
if [[ ${FORCE_CONTAINER:-} == 1 ]]; then   # the java -version expectation does not apply in container mode
  IMAGE=${TLC_IMAGE:-$(sed -n 's/^TLC_IMAGE=${TLC_IMAGE:-\(.*\)}$/\1/p' $RUNNER)}
  IMAGE_ID=$(docker image inspect --format '{{.Id}}' $IMAGE 2>&1 | sed -n 1p)
  print "LIVE a docker: checker.mode $(rj $R d.checker.mode)"
  print "LIVE a docker: checker.runtime $(rj $R d.checker.runtime)"
  print "LIVE a docker: checker.pinned $(rj $R d.checker.pinned)"
  print "LIVE a docker: image $IMAGE id $IMAGE_ID"
  is "P-9.1: (a) checker.mode is container" container "$(rj $R d.checker.mode)"
  is "P-9.1: (a) checker.runtime names the image and the id docker reports" "image $IMAGE id $IMAGE_ID" "$(rj $R d.checker.runtime)"
else
  is "P-9.1: (a) checker.mode is local" local "$(rj $R d.checker.mode)"
  is "P-9.1: (a) checker.runtime is the first line of java -version" "$(java -version 2>&1 | sed -n 1p)" "$(rj $R d.checker.runtime)"
fi
is "P-9.1: (a) build_head is the script's own git rev-parse" $BUILD "$(rj $R d.repos[0].build_head)"
is "P-9.1: (a) head is the script's own git rev-parse" "$(git -C $REPO rev-parse HEAD)" "$(rj $R d.repos[0].head)"
is "P-9.1: (a) date is today" "$(today)" "$(rj $R d.date)"
check "P-9.1: (a) the Binding build head line equals result.json" "  - build head $(rj $R d.repos[0].build_head)" "$SEC"
check "P-9.1: (a) the Binding HEAD line equals result.json" "  - HEAD $(rj $R d.repos[0].head)" "$SEC"
check "P-9.1: (a) the Binding model line equals result.json" "  - model $(rj $R d.model_digest)" "$SEC"
check "P-9.1: (a) the Binding Normal.cfg line equals result.json" "  - Normal.cfg $(rj $R "d.configs['Normal.cfg']")" "$SEC"
check "P-9.1: (a) the Binding checker line equals result.json" "  - checker $(rj $R d.checker.jar_sha256) pinned yes tla2tools 1.7.4" "$SEC"
check "P-9.1: (a) the Binding property line equals result.json" "  - property $(rj $R d.property.sha256)" "$SEC"
is "P-9.1: (a) the attempt dir holds exactly the five files" $'result.json\nrunner.json\nrunner.stderr\nrunner.stdout\ntlc' "$(ls $EVD/KI-1/$A1 | LC_ALL=C sort)"
is "P-9.1: (a) tlc/ holds exactly the three runs' output and exit codes" $'P-1.1.broken.out\nP-1.1.broken.rc\nP-1.1.normal.out\nP-1.1.normal.rc\nP-1.1.witness.out\nP-1.1.witness.rc' "$(ls $EVD/KI-1/$A1/tlc | LC_ALL=C sort)"
is "P-9.1: (a) rc of normal, witness and broken: 0, 12, 12" "0 12 12" "$(<$EVD/KI-1/$A1/tlc/P-1.1.normal.rc) $(<$EVD/KI-1/$A1/tlc/P-1.1.witness.rc) $(<$EVD/KI-1/$A1/tlc/P-1.1.broken.rc)"
check "P-9.1: (a) Evidence names that dir" "- Evidence: live.guards.evidence/KI-1/$A1" "$SEC"
untouched "(a)"; only_status KI-1 "$ROW1"
scn_end a

# ---- (b) Normal.cfg replaced by Broken.cfg's content: the rule is false in the normal bounds
print "== (b) KI-2: Normal.cfg takes Broken.cfg's content"
scn_start
swap_cfgs KI-2
ROW2=$(row KI-2)
rec KI-2 live-custom
B1=$(attempt KI-2); R=$EVD/KI-2/$B1/result.json; SEC=$(section KI-2)
is "P-9.2: (b) exit 1" 1 $RC
is "P-9.2: (b) Status is guard failed <today>: live-custom" "guard failed $(today): live-custom" "$(status_of KI-2)"
check "P-9.2: (b) the section's current result is failed" "- Current result: failed" "$SEC"
check "P-9.2: (b) the trace holds the double charge" "charges = 2" "$SEC"
check "P-9.2: (b) Evidence names the new attempt dir" "- Evidence: live.guards.evidence/KI-2/$B1" "$SEC"
is "P-9.2: (b) result.json outcome" failed "$(rj $R d.outcome)"
is "P-9.2: (b) result.json reason is the runner's outcome line" "P-2.1: VIOLATED" "$(rj $R d.reason)"
is "P-9.2: (b) date is today" "$(today)" "$(rj $R d.date)"
is "P-9.2: (b) checker.pinned" true "$(rj $R d.checker.pinned)"
is "P-9.2: (b) checker.jar_sha256" $PINNED_SHA "$(rj $R d.checker.jar_sha256)"
is "P-9.2: (b) build_head" $BUILD "$(rj $R d.repos[0].build_head)"
is "P-9.2: (b) head" "$(git -C $REPO rev-parse HEAD)" "$(rj $R d.repos[0].head)"
is "P-9.2: (b) model_digest is the canonical digest of the model dir" "$(digest $SP/live.guards/KI-2)" "$(rj $R d.model_digest)"
untouched "(b)"; only_status KI-2 "$ROW2"
scn_end b

# ---- (c) on (a)'s entry: Property.md removed, then rechecked
print "== (c) KI-1 again: Property.md removed"
scn_start
rm $SP/live.guards/KI-1/Property.md
rec KI-1
C1=$(attempt KI-1); SEC=$(section KI-1)
is "P-9.3: (c) exit 2" 2 $RC
is "P-9.3: (c) Status is guard blocked <today> (last pass <today>)" "guard blocked $(today) (last pass $(today))" "$(status_of KI-1)"
check "P-9.3: (c) the section's current result is blocked" "- Current result: blocked" "$SEC"
check "P-9.3: (c) the reason" "- Reason: Property.md not found in the model directory" "$SEC"
check "P-9.3: (c) Evidence names the recheck's attempt dir" "- Evidence: live.guards.evidence/KI-1/$C1" "$SEC"
check "P-9.3: (c) History lists the pass as stale" "  - $A1 pass stale" "$SEC"
scn_end c

# ---- (d) KI-4: a pass, an unchanged rerun, a rerun after a comment edit in Checkout.tla
print "== (d) KI-4: pass, unchanged rerun, comment edit"
scn_start
rec KI-4
D1=$(attempt KI-4); RD1=$EVD/KI-4/$D1/result.json
is "P-9.4: (d) the first run exits 0" 0 $RC
rec KI-4
D2=$(attempt KI-4); RD2=$EVD/KI-4/$D2/result.json
is "P-9.4: (d) the unchanged rerun exits 0" 0 $RC
is "P-9.4: (d) the unchanged rerun has the same model_digest" "$(rj $RD1 d.model_digest)" "$(rj $RD2 d.model_digest)"
check "P-9.4: (d) History lists the first pass as superseded" "  - $D1 pass superseded" "$(section KI-4)"
awk '{ print } /^EXTENDS Naturals$/ { print "\\* a comment edit" }' $SP/live.guards/KI-4/Checkout.tla > $W/Checkout.edited && mv $W/Checkout.edited $SP/live.guards/KI-4/Checkout.tla
rec KI-4
D3=$(attempt KI-4); RD3=$EVD/KI-4/$D3/result.json; SEC=$(section KI-4)
is "P-9.4: (d) the run after the comment edit exits 0" 0 $RC
[[ "$(rj $RD3 d.model_digest)" != "$(rj $RD1 d.model_digest)" ]]; is "P-9.4: (d) its model_digest differs from the first run's" 0 $?
is "P-9.4: (d) its model_digest is the canonical digest of the edited dir" "$(digest $SP/live.guards/KI-4)" "$(rj $RD3 d.model_digest)"
is "P-9.4: (d) Status is guarded <today>" "guarded $(today)" "$(status_of KI-4)"
check "P-9.4: (d) the section's current result is pass" "- Current result: pass" "$SEC"
check "P-9.4: (d) the Binding model line shows the new digest" "  - model $(rj $RD3 d.model_digest)" "$SEC"
check "P-9.4: (d) Evidence names the third attempt's dir" "- Evidence: live.guards.evidence/KI-4/$D3" "$SEC"
check "P-9.4: (d) History lists the first pass as stale" "  - $D1 pass stale" "$SEC"
check "P-9.4: (d) History lists the second pass as stale" "  - $D2 pass stale" "$SEC"
scn_end d

# ---- (e) KI-5: a pass, then an uncommitted edit to src/app.txt
print "== (e) KI-5: uncommitted change outside .claude/specs"
scn_start
rec KI-5
is "P-9.5: (e) the first run exits 0" 0 $RC
print more >> $REPO/src/app.txt
rec KI-5
E2=$(attempt KI-5); SEC=$(section KI-5)
is "P-9.5: (e) exit 2" 2 $RC
check "P-9.5: (e) Status is guard blocked" "guard blocked $(today) (last pass $(today))" "$(status_of KI-5)"
check "P-9.5: (e) the section's current result is blocked" "- Current result: blocked" "$SEC"
check "P-9.5: (e) the reason names the file" "- Reason: uncommitted changes outside .claude/specs: src/app.txt" "$SEC"
check "P-9.5: (e) Evidence names that attempt's dir" "- Evidence: live.guards.evidence/KI-5/$E2" "$SEC"
git -C $REPO checkout src/app.txt 2>/dev/null
is "P-9.5: (e) after git checkout the tree is clean outside .claude/specs" "" "$(git -C $REPO status --porcelain --untracked-files=all | grep -v ' \.claude/specs/')"
scn_end e

# ---- (f) KI-6: the two-rule model
print "== (f) KI-6: the two-rule model"
scn_start
rec KI-6
F1=$(attempt KI-6); R=$EVD/KI-6/$F1/result.json; SEC=$(section KI-6)
is "P-9.6: (f) exit 0" 0 $RC
is "P-9.6: (f) Status is guarded <today>" "guarded $(today)" "$(status_of KI-6)"
check "P-9.6: (f) the section's current result is pass" "- Current result: pass" "$SEC"
check "P-9.6: (f) the section's property is the sentence in the model's Property.md" "- Property: $(sentence $TWO/Property.md)" "$SEC"
is "P-9.6: (f) that sentence is the model's own" "A retry happens only after a timeout." "$(sentence $TWO/Property.md)"
is "P-9.6: (f) result.json outcome" pass "$(rj $R d.outcome)"
is "P-9.6: (f) two negative controls, one per rule" "AtMostOneCharge<-Broken.cfg(UseKey);NoRetryWithoutTimeout<-Broken.NoRetryWithoutTimeout.cfg(UseTimeout)" "$(rj $R 'd.negative_controls.map(n => n.rule + "<-" + n.config + "(" + n.constant + ")").join(";")')"
is "P-9.6: (f) the second control's output and exit code are on disk" $'P-6.1.broken.NoRetryWithoutTimeout.out\nP-6.1.broken.NoRetryWithoutTimeout.rc' "$(ls $EVD/KI-6/$F1/tlc | grep '^P-6.1.broken.NoRetryWithoutTimeout\.' | LC_ALL=C sort)"
scn_end f

# ---- (g) KI-7: a pass, then Normal.cfg replaced by Broken.cfg's content
print "== (g) KI-7: pass, then the rule is false in the normal bounds"
scn_start
rec KI-7
G1=$(attempt KI-7)
is "P-9.7: (g) the first run exits 0" 0 $RC
swap_cfgs KI-7
rec KI-7
G2=$(attempt KI-7); R=$EVD/KI-7/$G2/result.json; SEC=$(section KI-7)
is "P-9.7: (g) the recheck exits 1" 1 $RC
is "P-9.7: (g) Status is guard failed <today>: live-ki-7" "guard failed $(today): live-ki-7" "$(status_of KI-7)"
check "P-9.7: (g) the section's current result is failed" "- Current result: failed" "$SEC"
check "P-9.7: (g) the section has a trace" "State 1:" "$SEC"
is "P-9.7: (g) result.json outcome" failed "$(rj $R d.outcome)"
is "P-9.7: (g) result.json reason is the runner's outcome line" "P-7.1: VIOLATED" "$(rj $R d.reason)"
is "P-9.7: (g) date is today" "$(today)" "$(rj $R d.date)"
is "P-9.7: (g) checker.pinned" true "$(rj $R d.checker.pinned)"
is "P-9.7: (g) checker.jar_sha256" $PINNED_SHA "$(rj $R d.checker.jar_sha256)"
is "P-9.7: (g) build_head" $BUILD "$(rj $R d.repos[0].build_head)"
is "P-9.7: (g) head" "$(git -C $REPO rev-parse HEAD)" "$(rj $R d.repos[0].head)"
is "P-9.7: (g) model_digest is the canonical digest of the model dir" "$(digest $SP/live.guards/KI-7)" "$(rj $R d.model_digest)"
check "P-9.7: (g) Evidence names the recheck's attempt dir" "- Evidence: live.guards.evidence/KI-7/$G2" "$SEC"
check "P-9.7: (g) History lists the pass as stale" "  - $G1 pass stale" "$SEC"
scn_end g

# ---- (h) KI-8: a pass, then MaxAttempts = 1 (the witness cannot happen)
print "== (h) KI-8: pass, then no retry is possible"
scn_start
rec KI-8
H1=$(attempt KI-8)
is "P-9.8: (h) the first run exits 0" 0 $RC
for c in Normal Broken; do sed 's/MaxAttempts = 2/MaxAttempts = 1/' $SP/live.guards/KI-8/$c.cfg > $W/cfg.tmp && mv $W/cfg.tmp $SP/live.guards/KI-8/$c.cfg; done   # Broken.cfg keeps its one-constant difference
rec KI-8
H2=$(attempt KI-8); SEC=$(section KI-8)
is "P-9.8: (h) the recheck exits 2" 2 $RC
is "P-9.8: (h) Status is guard blocked <today> (last pass <today>)" "guard blocked $(today) (last pass $(today))" "$(status_of KI-8)"
check "P-9.8: (h) the section's current result is blocked" "- Current result: blocked" "$SEC"
check "P-9.8: (h) the reason says the witness was never reached" "witness never reached" "$(print -r -- "$SEC" | grep '^- Reason:')"
check "P-9.8: (h) Evidence names the recheck's attempt dir" "- Evidence: live.guards.evidence/KI-8/$H2" "$SEC"
check "P-9.8: (h) History lists the pass as stale" "  - $H1 pass stale" "$SEC"
scn_end h

print "== KI-3 was never checked =="
untouched "all eight scenarios"
is "P-9.11: KI-3 has no evidence dir" "" "$(ls $EVD 2>/dev/null | grep '^KI-3$')"
is "P-9.9: the eight LIVE lines printed, in order" "a b c d e f g h" "${LIVE_OK[*]}"

print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
