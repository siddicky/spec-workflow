#!/bin/zsh
# Live test, kept OUT of run-all (like orbstack.mjs): the real example model (fixtures/tlc/checkout) through the real runner
# (skills/spec-ralplan/scripts/tlc-check.sh) with real TLC. It needs Java 11+ (or docker) and the pinned tla2tools jar
# ($TLA2TOOLS_JAR, or ~/.cache/tlc/tla2tools-1.7.4.jar, downloaded and sha256-verified when absent).
#   zsh test/tlc-live.sh                     a local java
#   FORCE_CONTAINER=1 zsh test/tlc-live.sh   the version-pinned JRE container, through docker (the first run pulls the image)
# Expects P-3.1: holds with exit 0 for the example, the model directory byte-for-byte as it was (nothing written to the repo),
# the one-argument form from a copy of the directory, and two broken variants deciding the other way.
set -u
TD=${RT_TD:-${0:A:h}}
RUNNER=$TD/../../skills/spec-ralplan/scripts/tlc-check.sh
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

print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
