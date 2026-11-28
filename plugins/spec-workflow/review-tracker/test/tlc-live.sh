#!/bin/zsh
# Live test, kept OUT of run-all (like orbstack.mjs): the real example model (fixtures/tlc/checkout) through the real runner
# (skills/spec-guard/scripts/tlc-check.sh) with real TLC. It needs Java 11+ (or docker) and the pinned tla2tools jar
# ($TLA2TOOLS_JAR, or ~/.cache/tlc/tla2tools-1.7.4.jar, downloaded and sha256-verified when absent).
#   zsh test/tlc-live.sh                     a local java
#   FORCE_CONTAINER=1 zsh test/tlc-live.sh   the version-pinned JRE container, through docker (the first run pulls the image)
# Expects P-3.1: holds with exit 0 for the example, the model directory byte-for-byte as it was (nothing written to the repo),
# the one-argument form from a copy of the directory, two broken variants deciding the other way, and the guard stage's
# recording script (skills/spec-guard/scripts/guard-record.mjs) on the example with and without its broken configuration.
set -u
TD=${RT_TD:-${0:A:h}}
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
is "...and the copy holds only the files it started with" "" "$(cd $W/self && ls -A | grep -v '^\(Broken.cfg\|Checkout.tla\|Normal.cfg\|Rules.tla\|tlc-check.sh\)$')"

print "== a rule that is false in the normal configuration =="
mkdir -p $W/violated; cp $MODEL/* $W/violated/; cp $MODEL/Broken.cfg $W/violated/Normal.cfg
OUT=$(sh $RUNNER P-3.1 $W/violated 2>&1); RC=$?
is "P-3.1: VIOLATED" "P-3.1: VIOLATED" "${OUT##*$'\n'}"
is "...exit 1" 1 $RC
check "...with the double charge on the path" "charges = 2" "$OUT"

print "== a model whose witness cannot happen (no retry) =="
mkdir -p $W/noretry; cp $MODEL/* $W/noretry/; sed 's/MaxAttempts = 2/MaxAttempts = 1/' $MODEL/Normal.cfg > $W/noretry/Normal.cfg
OUT=$(sh $RUNNER P-3.1 $W/noretry 2>&1); RC=$?
check "the witness is never reached: not checked" "P-3.1: NOT CHECKED (witness never reached" "${OUT##*$'\n'}"
is "...exit 2" 2 $RC

print "== two rules, a negative control for each =="
mkdir -p $W/tworules; cp $MODEL/* $W/tworules/
awk '{ print } /^AtMostOneCharge ==/ { print "AttemptsBounded == attempts <= 2" }' $MODEL/Rules.tla > $W/tworules/Rules.tla
sed 's/^INVARIANT AtMostOneCharge$/INVARIANT AtMostOneCharge AttemptsBounded/' $MODEL/Normal.cfg > $W/tworules/Normal.cfg
sed 's/UseKey = TRUE/UseKey = FALSE/' $W/tworules/Normal.cfg > $W/tworules/Broken.cfg
OUT=$(sh $RUNNER P-3.1 $W/tworules 2>&1); RC=$?
check "without Broken.AttemptsBounded.cfg: not checked, naming the rule" "P-3.1: NOT CHECKED (no broken config violates AttemptsBounded" "${OUT##*$'\n'}"
sed 's/MaxAttempts = 2/MaxAttempts = 3/' $W/tworules/Normal.cfg > $W/tworules/Broken.AttemptsBounded.cfg
OUT=$(sh $RUNNER P-3.1 $W/tworules 2>&1); RC=$?
print -r -- "$OUT" | grep 'negative control' | sed 's/^/    /'
is "with both negative controls: holds" "P-3.1: holds" "${OUT##*$'\n'}"
is "...exit 0" 0 $RC
check "...AtMostOneCharge credited to Broken.cfg" "negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)" "$OUT"
check "...AttemptsBounded credited to Broken.AttemptsBounded.cfg" "negative control: AttemptsBounded <- Broken.AttemptsBounded.cfg (constant MaxAttempts)" "$OUT"

print "== the recording script, with the real checker =="
RECORD=$TD/../../skills/spec-guard/scripts/guard-record.mjs
G=$W/guard; mkdir -p $G/specs $G/broken $G/asis
cp $MODEL/* $G/asis/; cp $MODEL/* $G/broken/; cp $MODEL/Broken.cfg $G/broken/Normal.cfg   # the rule is false in the normal bounds
# What the recorder binds a guard to: the code it covers (a committed file in a git repo the tracker names as `repo`) and, in
# each model directory, guard.json (the property, its kind, the covered file and symbol, the implementation negative control).
# guard.json is written into the copies, never into $MODEL, which the cases above compare byte for byte.
mkdir -p $G/repo/src
print 'export function retryCharge(key) {\n  return provider.charge({ key });\n}' > $G/repo/src/checkout.ts
git -C $G/repo init -q
git -C $G/repo add -A
git -C $G/repo -c user.email=t@example.com -c user.name=t -c commit.gpgsign=false commit -qm base
for d in $G/broken $G/asis; do
  print '{"property":"A retry never charges twice","kind":"safety","coverage":[{"path":"src/checkout.ts","symbols":["retryCharge"]}],"negative_control":{"correspondence":"unverified"}}' > $d/guard.json
done
print '{"kind":"implement","slug":"live","status":"closed","outcome":"complete","repo":"repo"}' > $G/tracker.json   # repo: relative to this file
printf '%s\n' '# Known issues: live' '' '| KI | From | Trigger | Signal in production | Fix if it happens | Status |' '|---|---|---|---|---|---|' \
  '| KI-1 | plan F-1 | a retry after a timeout | two charges | send the key | open |' \
  '| KI-2 | plan F-2 | a retry after a timeout | two charges | send the key | open |' > $G/specs/live.known-issues.md
section() { awk -v h="## $1" '$0 == h { on = 1; print; next } /^## / { on = 0 } on' $G/specs/live.guards.md; }
OUT=$(node $RECORD $G/specs live KI-1 $G/broken $G/tracker.json 2>&1); RC=$?
is "guard-record on the model with the broken configuration: exit 1" 1 $RC
check "...the section for KI-1 has result failed" "- Result: failed" "$(section KI-1)"
check "...and the counterexample trace" "State 1:" "$(section KI-1)"
check "...and the Status cell says guard failed" "guard failed" "$(grep '^| KI-1 ' $G/specs/live.known-issues.md)"
OUT=$(node $RECORD $G/specs live KI-2 $G/asis $G/tracker.json 2>&1); RC=$?
is "guard-record on the same model as it is: exit 0" 0 $RC
check "...the section for KI-2 has result pass" "- Result: pass" "$(section KI-2)"
check "...and the Status cell says guarded" "guarded" "$(grep '^| KI-2 ' $G/specs/live.known-issues.md)"
check "...the section names the negative control the real checker credited" "- Negative controls: AtMostOneCharge <- Broken.cfg" "$(section KI-2)"
check "...the manifest has the passing entry bound to the covered file" '"status": "model_checked"' "$(cat $G/specs/live.guards.json)"
check "...and the failed one with its trace" '"status": "violated"' "$(cat $G/specs/live.guards.json)"

print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
