#!/bin/zsh
# Contract test: skills/spec-guard/scripts/tlc-check.sh, the runner behind a property pin. No Java, no docker, no network:
# TLC_CMD points at fixtures/tlc/fake-tlc.sh (the fake java, docker and curl on PATH serve the identity and resolution cases
# instead), which replays REAL TLC 2.19 output captured in fixtures/tlc/captured/ (its README says which model variant produced
# each file, and marks the few SYNTHETIC ones).
# test/tlc-live.sh runs the same runner against real TLC; it is not part of run-all.
#   1. the evidence rules: every captured outcome in the run it would arrive in, with the outcome line, the exit code, the
#      number of TLC runs made, and the counterexample path printed last before the outcome
#   2. what the runner passes to TLC and what it leaves behind
#   3. several pins in one command (P-3.1 next to P-3.10)
#   4. the check command form: the script run from its own model directory
#   5. shapes of Normal.cfg: INVARIANTS over several lines, comments, a second rule
#   6. usage errors, a shell error ending with 2 and not 1
#   7. the output stays inside the executor's window (last 60 lines and 4,000 characters of a failing check)
#   8. choosing Java or the container, and the pinned jar (download, sha256), with fake java, docker and curl on PATH
#   9. a symlink (or fifo) in the model directory is refused, so it cannot redirect a write the runner makes
#  Groups (--only <group>), each case labelled with its pin id (PASS: P-2.1 ...):
#  10. delta        a broken config differs from Normal.cfg in exactly one CONSTANT value, read literal-aware
#  11. per-rule     every rule has its own negative control (Broken.cfg, or Broken.<Rule>.cfg)
#  12. finished     a run is decided only when TLC finished and its exit code agrees with its output
#  13. evidence     TLC_EVIDENCE_DIR: raw output written in place, the exit code after it
#  15. identity     the three `tlc-check: checker` lines, capture.sh, ac13-tlc.sh, --only itself
#  14. safety       a Normal.cfg with a PROPERTY is refused
#      pinned-jar   the cases that need the real pinned jar (set TLC_REAL_JAR); `all` neither runs nor counts them
# Usage: zsh test-tlc-check.sh                 every case, the pinned-jar ones too when the jar is there (SKIP when not)
#        zsh test-tlc-check.sh --only <group>  one group, or `all` (every case but pinned-jar); prints "<group>: <n> cases run"
#   and exits 1 for an unknown group, for fewer cases than the group declares, for a failed case, and for a SKIP in `all`.
# Scratch under /tmp/rt-tlc-check (the shard runner rewrites that path; TLC_CHECK_ROOT moves it for a private run).
set -u
SELF=${0:A}
TD=${RT_TD:-${0:A:h}}
RUNNER=${RT_RUNNER:-$TD/../../skills/spec-guard/scripts/tlc-check.sh}   # RT_RUNNER: a mutated copy, to see the test fail
[[ -z ${RT_TD:-}${RT_RUNNER:-} ]] || print "test-tlc-check: overrides in effect: RT_TD=${RT_TD:-} RT_RUNNER=${RT_RUNNER:-}"
FX=$TD/fixtures/tlc

# the groups, and how many cases each declares (the sum of the cases the script calls with `kase`)
typeset -A DECLARED CASES
DECLARED=(delta 34 per-rule 13 finished 22 evidence 11 identity 9 safety 6 pinned-jar 1 all 119)
ONLY=""
case ${1:-} in
  "") ;;
  --only) ONLY=${2:-}; (( $# == 2 )) || { print -u2 "usage: test-tlc-check.sh [--only <group>]"; exit 1; } ;;
  *) print -u2 "usage: test-tlc-check.sh [--only <group>]"; exit 1 ;;
esac
if [[ -n $ONLY && $ONLY != all && -z ${DECLARED[$ONLY]:-} ]]; then
  print -u2 "test-tlc-check: unknown group $ONLY (groups: delta per-rule finished evidence identity safety pinned-jar all)"; exit 1
fi

T=${TLC_CHECK_ROOT:-/tmp/rt-tlc-check}
rm -rf $T && mkdir -p $T/tmp $T/models $T/elsewhere $T/synth
export TMPDIR=$T/tmp   # the runner's temp copies land here, so anything left behind is visible
export TLC_CMD=$FX/fake-tlc.sh FAKE_FIXTURES=$FX/captured FAKE_LOG=$T/fake.log
unset TLA2TOOLS_JAR TLC_FORCE_CONTAINER TLC_IMAGE TLC_EVIDENCE_DIR
SH=${RT_SH:-sh}

pass=0; fail=0; skips=0; CUR_PIN=""
# sel <group>: whether this group's cases run (every case with no argument; `all` is every group but pinned-jar)
sel() { [[ -z $ONLY || $ONLY == $1 || ( $ONLY == all && $1 != pinned-jar ) ]]; }
# kase <group> <pin id or -> <what>: one case starts. Its assertions are labelled with the pin id, first.
kase() {
  CASES[$1]=$(( ${CASES[$1]:-0} + 1 ))
  [[ $1 == pinned-jar ]] || CASES[all]=$(( ${CASES[all]:-0} + 1 ))
  [[ $2 == - ]] && CUR_PIN="" || CUR_PIN="$2 "
}
ok() { pass=$((pass+1)); print "PASS: $CUR_PIN$1"; }
no() { fail=$((fail+1)); print "FAIL: $CUR_PIN$1\n  $2\n  got: ${3:0:500}"; }
check() { if [[ "$3" == *"$2"* ]]; then ok "$1"; else no "$1" "want: $2" "$3"; fi }
is() { if [[ "$3" == "$2" ]]; then ok "$1"; else no "$1" "want: $2" "$3"; fi }
matches() { if [[ "$3" =~ $2 ]]; then ok "$1"; else no "$1" "want match: $2" "$3"; fi }
lacks() { if [[ "$3" != *"$2"* ]]; then ok "$1"; else no "$1" "must not contain: $2" "$3"; fi }

# a model directory: the example model plus the replay map (config -> captured fixture)
mkmodel() { # mkmodel <name> <normal fixture> <witness fixture> <broken fixture>
  local d=$T/models/$1
  rm -rf $d; mkdir -p $d; cp $FX/checkout/* $d/
  printf '%s\n' "Normal.cfg $2" "Witness.cfg $3" "Broken.cfg $4" > $d/replay.map
}
# run the runner from $T/elsewhere with the given arguments: OUT (stdout), ERR, RC, and $T/fake.log (one line per TLC call)
run() {
  rm -f $T/fake.log $T/fake.log.witness.cfg $T/fake.log.witness.tla
  OUT=$(cd $T && $SH $RUNNER "$@" 2>$T/stderr.txt); RC=$?
  ERR=$(<$T/stderr.txt)
}
calls() { local n; n=$( { grep -c '^cwd=' $T/fake.log 2>/dev/null || true; } ); print -r -- "${n:-0}"; }
OUTRE='^P-[0-9]+\.[0-9]+: (holds|VIOLATED|NOT CHECKED \(.*\))$'
count_outcomes() { print -r -- "$OUT" | grep -cE "$OUTRE" || true; }
last_line() { print -r -- "${OUT##*$'\n'}"; }
line_before_last() { print -r -- "$OUT" | tail -2 | head -1; }
nlines() { print -r -- "$OUT" | wc -l | tr -d ' '; }
occurs() { print -r -- "$OUT" | grep -cFx -- "$1" || true; }   # how often an output line appears
snapshot() { (cd $1 && find . | LC_ALL=C sort | xargs cksum 2>&1); }

# one pin through three fixtures: the outcome line is the only one, and the last; the exit code; how many TLC runs happened;
# the path printed right before a VIOLATED or deadlock outcome; the output fits the executor's window; no -continue.
# XGROUP and XPIN (set in front of the call) name the group and the pin id of the case; the default is a legacy case.
expect() { # expect <label> <normal> <witness> <broken> <exit> <TLC runs> <outcome regex> [path]
  local label=$1 want_rc=$5 want_calls=$6 re=$7 wantpath=${8:-}
  kase ${XGROUP:-legacy} ${XPIN:--} "$label"
  mkmodel c $2 $3 $4
  run P-3.1 models/c
  is "$label: exit $want_rc" $want_rc $RC
  is "$label: exactly one outcome line" 1 "$(count_outcomes)"
  matches "$label: the outcome is the last line" "$re" "$(last_line)"
  is "$label: TLC runs made" $want_calls "$(calls)"
  [[ -n $wantpath ]] && matches "$label: the counterexample path comes last before the outcome" '^State [0-9]+: ' "$(line_before_last)"
  (( $(nlines) <= 60 && ${#OUT} <= 4000 )) && ok "$label: output fits 60 lines and 4000 characters" || no "$label: output fits 60 lines and 4000 characters" "output is $(nlines) lines, ${#OUT} characters" ""
  lacks "$label: -continue is never passed" "-continue" "$(<$T/fake.log)"
}


# ---- fakes for the Java/Docker/curl cases (sections 8 and 14): java, docker and curl on PATH, and lrun to use them
mkdir -p $T/bin $T/cache
cat > $T/bin/java <<'EOF2'
#!/bin/sh
if [ "${1:-}" = -version ]; then printf 'openjdk version "%s" 2026-01-01\n' "${FAKE_JAVA_VERSION:-21.0.1}" >&2; exit "${FAKE_JAVA_RC:-0}"; fi
echo "java $*" >> "$FAKE_CALLS"
while [ $# -gt 0 ] && [ "$1" != tlc2.TLC ]; do shift; done; shift
exec "$FAKE_TLC" "$@"
EOF2
cat > $T/bin/docker <<'EOF2'
#!/bin/sh
echo "docker $*" >> "$FAKE_CALLS"
case "${1:-}" in
  info) exit "${FAKE_DOCKER_RC:-0}" ;;
  image) [ "${FAKE_IMAGE_RC:-0}" = 0 ] && echo sha256:feedface; exit "${FAKE_IMAGE_RC:-0}" ;;
  pull) exit "${FAKE_PULL_RC:-0}" ;;
  run)
    host=""; prev=""
    for a in "$@"; do
      case $prev in -v) case $a in *:/work) host=${a%:/work} ;; esac ;; esac
      prev=$a
    done
    while [ $# -gt 0 ] && [ "$1" != tlc2.TLC ]; do shift; done; shift
    cd "$host" && exec "$FAKE_TLC" "$@" ;;
esac
EOF2
cat > $T/bin/curl <<'EOF2'
#!/bin/sh
echo "curl $*" >> "$FAKE_CALLS"
out=""; prev=""
for a in "$@"; do [ "$prev" = -o ] && out=$a; prev=$a; done
cp "$FAKE_CURL_BODY" "$out"
EOF2
chmod +x $T/bin/java $T/bin/docker $T/bin/curl
print junk > $T/junk.jar; print junk > $T/fake.jar
PINNED_SHA=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
REAL_JAR=${TLC_REAL_JAR:-$HOME/.cache/tlc/tla2tools-1.7.4.jar}
mkmodel c pass-normal witness-reached broken-violated
# lrun <VAR=value ...>: the runner with real PATH lookup of the fakes, no TLC_CMD, the fake jar unless the arguments say otherwise
lrun() {
  rm -f $T/calls.log $T/fake.log; : > $T/calls.log
  OUT=$(cd $T && env -u TLC_CMD -u TLA2TOOLS_JAR -u TLC_FORCE_CONTAINER PATH=$T/bin:$PATH TLA2TOOLS_JAR=$T/fake.jar XDG_CACHE_HOME=$T/cache FAKE_CALLS=$T/calls.log FAKE_TLC=$FX/fake-tlc.sh FAKE_CURL_BODY=$T/junk.jar "$@" $SH $RUNNER P-3.1 models/c 2>&1); RC=$?
  CALLS=$(<$T/calls.log)
}
FAKE_SHA=$(shasum -a 256 $T/fake.jar | awk '{print $1}')

if sel legacy; then
print "== 1. every captured outcome, one pin =="
kase legacy - "section 1"
#      label                                   normal                witness           broken            exit runs outcome
expect "pass"                                  pass-normal           witness-reached   broken-violated   0 3 '^P-3\.1: holds$'
expect "rule violated in the normal config"    normal-violated       witness-reached   broken-violated   1 1 '^P-3\.1: VIOLATED$' path
expect "rule violated by the initial state"    initial-state-violated witness-reached  broken-violated   1 1 '^P-3\.1: VIOLATED$' path
XPIN=P-4.1 expect "witness never reached"                 pass-normal           witness-unreached broken-violated   2 2 '^P-3\.1: NOT CHECKED \(witness never reached: .*\)$'
expect "broken config clean"                   pass-normal           witness-reached   broken-clean      2 3 '^P-3\.1: NOT CHECKED \(broken config does not violate the rule'
expect "broken config fails by deadlock"       pass-normal           witness-reached   broken-deadlock   2 3 '^P-3\.1: NOT CHECKED \(broken config: deadlock reached' path
expect "broken config fails by a parse error"  pass-normal           witness-reached   parse-error       2 3 '^P-3\.1: NOT CHECKED \(broken config: Parsing or semantic analysis failed\. - Encountered'
expect "broken config fails by a config error" pass-normal           witness-reached   broken-cfg-error  2 3 '^P-3\.1: NOT CHECKED \(broken config: TLC threw an unexpected exception\. - .*configuration file'
expect "broken config violates another rule"   pass-normal           witness-reached   broken-other-rule 2 3 '^P-3\.1: NOT CHECKED \(broken config violates AttemptsBounded, not a rule named in Normal\.cfg\)$' path
expect "normal config explores zero states"    zero-states           witness-reached   broken-violated   2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC explored 0 states\)$'
expect "normal config deadlocks"               normal-deadlock       witness-reached   broken-violated   2 1 '^P-3\.1: NOT CHECKED \(normal config: deadlock reached\)$' path
expect "normal config fails by a parse error"  parse-error           witness-reached   broken-violated   2 1 '^P-3\.1: NOT CHECKED \(normal config: Parsing or semantic analysis failed'
expect "TLC prints nothing"                    empty                 witness-reached   broken-violated   2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC produced no output\)$'
expect "witness run reports another invariant" pass-normal normal-violated broken-violated 2 2 '^P-3\.1: NOT CHECKED \(witness never reached: TLC reported AtMostOneCharge, not NotWitness\)$'

# -continue: TLC prints its violations, then "No error has been found", and exits 0. Never holds.
# TLC exited 0 here, so the output (violated) and the exit code disagree: the run is not decided, and no path is printed
expect "a -continue run (exit 0, violations, 'No error has been found') is not holds" continue-violations witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC output \(violated\) and exit 0 disagree\)$'
check "the -continue fixture really is that shape" "No error has been found" "$(<$FX/captured/continue-violations.out)"
is "...and exits 0" 0 "$(<$FX/captured/continue-violations.rc)"
lacks "...VIOLATED is never claimed" "VIOLATED" "$OUT"
lacks "...no line says holds" ": holds" "$OUT"
is "...no counterexample is printed" 0 "$(print -r -- "$OUT" | grep -c '^State 1: ')"
mkmodel c pass-normal witness-reached broken-violated; run P-3.1 models/c
check "the pass run reports the witness steps" "witness reached in the normal bounds: Send, Handle, Timeout, Send, Receive" "$OUT"
check "the pass run reports the broken config's violation" "broken config violates rule AtMostOneCharge: Send, Handle, Timeout, Send, Handle" "$OUT"
mkmodel c normal-violated witness-reached broken-violated; run P-3.1 models/c
check "a counterexample line shows the changed variables" 'State 6: [Handle] reqs = {} /\ resps = {1, 2} /\ charges = 2' "$OUT"
check "...and the first state shows them all" 'State 1: [Init] ' "$OUT"
mkmodel c initial-state-violated witness-reached broken-violated; run P-3.1 models/c
check "an initial-state violation prints its one-state path" 'State 1: [Init] ' "$OUT"
mkmodel c pass-normal witness-unreached broken-violated; run P-3.1 models/c
check "the witness reason says why" "the normal bounds never reach it" "$OUT"

print "== 2. what TLC is given, what is left behind =="
kase legacy - "section 2"
mkmodel c pass-normal witness-reached broken-violated
before=$(cd $T/models/c && find . | LC_ALL=C sort | xargs cksum 2>&1)
run P-3.1 models/c
is "the pass run holds" "P-3.1: holds" "$(last_line)"
is "the model directory is unchanged (names, sizes, checksums)" "$before" "$(cd $T/models/c && find . | LC_ALL=C sort | xargs cksum 2>&1)"
is "nothing is left in TMPDIR" "" "$(ls -A $T/tmp)"
LOG=$(<$T/fake.log)
is "three TLC runs" 3 "$(print -r -- "$LOG" | wc -l | tr -d ' ')"
check "run 1: the normal config on Rules" "args=-workers 1 -metadir states -config Normal.cfg Rules" "$(print -r -- "$LOG" | sed -n 1p)"
check "run 2: the generated witness config on the generated wrapper" "args=-workers 1 -metadir states -config Witness.cfg TlcWitnessCheck" "$(print -r -- "$LOG" | sed -n 2p)"
check "run 3: the broken config on Rules" "args=-workers 1 -metadir states -config Broken.cfg Rules" "$(print -r -- "$LOG" | sed -n 3p)"
lacks "no run passes -continue" "-continue" "$LOG"
is "run 1 sees the model directory's files and nothing else (TLC's output is kept outside the copy)" "Broken.cfg Checkout.tla Normal.cfg Property.md Rules.tla replay.map" "$(print -r -- "$LOG" | sed -n 1p | sed 's/.* files=//')"
is "run 2 sees them plus the generated Witness.cfg and wrapper module" "Broken.cfg Checkout.tla Normal.cfg Property.md Rules.tla TlcWitnessCheck.tla Witness.cfg replay.map" "$(print -r -- "$LOG" | sed -n 2p | sed 's/.* files=//')"
is "run 3 sees the model directory's files again, none left from run 2" "Broken.cfg Checkout.tla Normal.cfg Property.md Rules.tla replay.map" "$(print -r -- "$LOG" | sed -n 3p | sed 's/.* files=//')"
dirs=$(print -r -- "$LOG" | sed 's/^cwd=\([^ ]*\) .*/\1/')
is "each run has its own directory" 3 "$(print -r -- "$dirs" | sort -u | wc -l | tr -d ' ')"
bad=0; for d in ${(f)dirs}; do [[ $d == ${T:A}/tmp/tlc-check.*/run[123] && $d != ${T:A}/models/c ]] || bad=1; done
is "...a private copy under TMPDIR, never the model directory" 0 $bad
WCFG=$(<$T/fake.log.witness.cfg)
is "the witness config is Normal.cfg with its INVARIANT lines replaced by NotWitness" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = TRUE\n  MaxAttempts = 2\nINVARIANT NotWitness' "$WCFG"
check "the witness wrapper extends Rules" "EXTENDS Rules" "$(<$T/fake.log.witness.tla)"
check "...and negates the witness" "NotWitness == ~Witness" "$(<$T/fake.log.witness.tla)"
mkmodel c normal-violated witness-reached broken-violated; run P-3.1 models/c
is "a failing run leaves nothing in TMPDIR either" "" "$(ls -A $T/tmp)"
mkmodel c pass-normal witness-reached broken-clean; run P-3.1 models/c
is "...nor does a not-checked run" "" "$(ls -A $T/tmp)"

print "== 3. several pins in one command =="
kase legacy - "section 3"
mkmodel a pass-normal witness-unreached broken-violated     # P-3.1: the witness is never reached
mkmodel b pass-normal witness-reached broken-violated       # P-3.10: holds
mkmodel v normal-violated witness-reached broken-violated   # violated
run P-3.1 models/a P-3.10 models/b
is "P-3.1 not checked, P-3.10 holds: exit 2" 2 $RC
is "two outcome lines" 2 "$(count_outcomes)"
is "P-3.10 holds is its own line" 1 "$(print -r -- "$OUT" | grep -cFx 'P-3.10: holds')"
is "P-3.10: holds does not count as P-3.1" 0 "$(print -r -- "$OUT" | grep -cFx 'P-3.1: holds')"
is "no unanchored 'P-3.1: holds' hides in any line" 0 "$(print -r -- "$OUT" | grep -c '^P-3\.1: holds')"
check "P-3.1 is reported not checked" $'\nP-3.1: NOT CHECKED (witness never reached' $'\n'"$OUT"
run P-3.10 models/b P-3.1 models/a
is "the other order: exit 2" 2 $RC
is "P-3.10 holds" 1 "$(print -r -- "$OUT" | grep -cFx 'P-3.10: holds')"
is "P-3.1 is still not holds" 0 "$(print -r -- "$OUT" | grep -cFx 'P-3.1: holds')"
run P-3.1 models/b P-3.10 models/b
is "both hold: exit 0" 0 $RC
is "both hold: two outcome lines" 2 "$(count_outcomes)"
is "both hold: P-3.1" 1 "$(print -r -- "$OUT" | grep -cFx 'P-3.1: holds')"
is "both hold: P-3.10" 1 "$(print -r -- "$OUT" | grep -cFx 'P-3.10: holds')"
run P-3.1 models/v P-3.2 models/a
is "VIOLATED and not checked: exit 1" 1 $RC
is "...two outcome lines" 2 "$(count_outcomes)"
check "...P-3.1 violated" $'\nP-3.1: VIOLATED\n' $'\n'"$OUT"$'\n'
check "...P-3.2 not checked" $'\nP-3.2: NOT CHECKED (witness never reached' $'\n'"$OUT"
run P-3.1 models/v P-3.2 models/b
is "VIOLATED and holds: exit 1" 1 $RC
matches "...the path sits right before its own pin's outcome" '^State [0-9]+: ' "$(print -r -- "$OUT" | grep -B1 -Fx 'P-3.1: VIOLATED' | head -1)"
is "...P-3.2 holds" 1 "$(print -r -- "$OUT" | grep -cFx 'P-3.2: holds')"
is "...and TLC ran 1 + 3 times" 4 "$(calls)"
is "three pins, every outcome line once" 3 "$(run P-3.1 models/b P-3.2 models/b P-3.3 models/b; count_outcomes)"

print "== 4. the check command form: the script runs the model in its own directory =="
kase legacy - "section 4"
rm -rf $T/self; mkdir -p $T/self; cp $FX/checkout/* $T/self/; cp $RUNNER $T/self/tlc-check.sh
printf '%s\n' "Normal.cfg pass-normal" "Witness.cfg witness-reached" "Broken.cfg broken-violated" > $T/self/replay.map
[[ -x $RUNNER ]] && { pass=$((pass+1)); print "PASS: the runner is executable"; } || { fail=$((fail+1)); print "FAIL: the runner is not executable"; }
rm -f $T/fake.log
OUT=$(cd $T/elsewhere && $SH $T/self/tlc-check.sh P-3.1 2>&1); RC=$?
is "P-3.1 alone checks the script's own directory: holds" "P-3.1: holds" "$(last_line)"
is "...exit 0" 0 $RC
is "...three TLC runs" 3 "$(calls)"
OUT=$(cd $T/self && ./tlc-check.sh P-3.1 2>&1); RC=$?
is "run as ./tlc-check.sh from its directory: holds" "P-3.1: holds" "$(last_line)"
is "the script directory is unchanged after the runs" "" "$(cd $T/self && ls -A | grep -v '^\(Broken.cfg\|Checkout.tla\|Normal.cfg\|Property.md\|Rules.tla\|replay.map\|tlc-check.sh\)$')"
printf '%s\n' "Normal.cfg normal-violated" "Witness.cfg witness-reached" "Broken.cfg broken-violated" > $T/self/replay.map
OUT=$(cd $T/elsewhere && $SH $T/self/tlc-check.sh P-3.1 2>&1); RC=$?
is "...and VIOLATED there: exit 1" 1 $RC
is "...with the outcome last" "P-3.1: VIOLATED" "$(last_line)"

print "== 5. shapes of Normal.cfg =="
kase legacy - "section 5"
# INVARIANTS over several lines, comments, a second rule, a keyword after the list. A second rule needs its own negative
# control: Broken.cfg (violates AtMostOneCharge) and Broken.AttemptsBounded.cfg (violates AttemptsBounded) are each Normal.cfg
# with UseKey = FALSE, because the runner refuses any other difference.
mkmodel m pass-normal witness-reached broken-violated
print "Broken.AttemptsBounded.cfg broken-other-rule" >> $T/models/m/replay.map
cat > $T/models/m/Normal.cfg <<'EOF'
\* the bounds
SPECIFICATION Spec
CONSTANTS UseKey = TRUE
          MaxAttempts = 2
INVARIANTS
  (* the rules *)
  AtMostOneCharge   \* the promise
  AttemptsBounded
CHECK_DEADLOCK TRUE
EOF
sed 's/UseKey = TRUE/UseKey = FALSE/' $T/models/m/Normal.cfg > $T/models/m/Broken.cfg
cp $T/models/m/Broken.cfg $T/models/m/Broken.AttemptsBounded.cfg
cp $T/models/m/Broken.cfg $T/models/m/Broken.AtMostOneCharge.cfg   # every rule of a two-rule pin names its own control (Broken.cfg already covers this one; the file is never run)
run P-3.1 models/m
is "two rules over several lines, a negative control for each (Broken.cfg and Broken.AttemptsBounded.cfg): holds" "P-3.1: holds" "$(last_line)"
is "...exit 0" 0 $RC
is "...four TLC runs: normal, witness and one per negative control" 4 "$(calls)"
WCFG=$(<$T/fake.log.witness.cfg)
lacks "the witness config drops the first rule" "AtMostOneCharge" "$WCFG"
lacks "...and the second" "AttemptsBounded" "$WCFG"
check "...keeps what is not an invariant" $'SPECIFICATION Spec\nCONSTANTS UseKey = TRUE\n          MaxAttempts = 2' "$WCFG"
check "...keeps the keyword after the list" "CHECK_DEADLOCK TRUE" "$WCFG"
is "...and has exactly one INVARIANT line" 1 "$(print -r -- "$WCFG" | grep -c 'INVARIANT')"
check "the rules are listed in the detail line" "rule: AtMostOneCharge AttemptsBounded" "$OUT"
printf '%s\n' 'SPECIFICATION Spec' 'CONSTANTS UseKey = TRUE' '          MaxAttempts = 2' 'INVARIANT AtMostOneCharge AttemptsBounded \* both' > $T/models/m/Normal.cfg
sed 's/UseKey = TRUE/UseKey = FALSE/' $T/models/m/Normal.cfg > $T/models/m/Broken.cfg
cp $T/models/m/Broken.cfg $T/models/m/Broken.AttemptsBounded.cfg
cp $T/models/m/Broken.cfg $T/models/m/Broken.AtMostOneCharge.cfg   # every rule of a two-rule pin names its own control (Broken.cfg already covers this one; the file is never run)
run P-3.1 models/m
is "both rules on one INVARIANT line, a negative control for each: holds" "P-3.1: holds" "$(last_line)"
is "...the witness config keeps one INVARIANT line" 1 "$(grep -c 'INVARIANT' $T/fake.log.witness.cfg)"
printf '%s\n' 'SPECIFICATION Spec' 'CONSTANTS UseKey = TRUE' '          MaxAttempts = 2' '\* INVARIANT AtMostOneCharge' > $T/models/m/Normal.cfg
run P-3.1 models/m
is "an INVARIANT inside a comment is no rule: not checked" "P-3.1: NOT CHECKED (Normal.cfg names no INVARIANT)" "$(last_line)"
is "...exit 2" 2 $RC
is "...TLC never ran" 0 "$(calls)"
# a Broken.cfg that violates a name Normal.cfg does not list
mkmodel m pass-normal witness-reached broken-other-rule
run P-3.1 models/m
is "Broken violates AttemptsBounded, Normal names only AtMostOneCharge: not checked" 2 $RC

print "== 6. usage errors, a shell error ends with 2 =="
kase legacy - "section 6"
run
is "no arguments: exit 2" 2 $RC
check "...a usage message on stderr" "usage:" "$ERR"
is "...nothing on stdout" "" "$OUT"
run P-3.1 models/c P-3.2
is "a pin without its directory: exit 2" 2 $RC
check "...usage on stderr" "usage:" "$ERR"
run P-3.1x
is "a malformed pin id: exit 2" 2 $RC
check "...named on stderr" "not a pin id: P-3.1x" "$ERR"
run models/c
is "a directory where a pin id belongs: exit 2" 2 $RC
run P-3.1 P-3.2
is "two pin ids and no directory: exit 2" 2 $RC
is "...TLC never ran" 0 "$(calls)"
run P-3.1 models/nope
is "a missing model directory is not checked" "P-3.1: NOT CHECKED (Rules.tla not found in models/nope)" "$(last_line)"
is "...exit 2" 2 $RC
mkmodel c pass-normal witness-reached broken-violated; rm $T/models/c/Broken.cfg
run P-3.1 models/c
is "a missing Broken.cfg is not checked" "P-3.1: NOT CHECKED (Broken.cfg not found in models/c)" "$(last_line)"
is "...before TLC runs at all" 0 "$(calls)"
mkmodel c pass-normal witness-reached broken-violated
OUT=$(cd $T && TLC_CMD=/nonexistent/tlc $SH $RUNNER P-3.1 models/c 2>&1); RC=$?
matches "a TLC_CMD that cannot run is not checked" '^P-3\.1: NOT CHECKED \(normal config: TLC could not be started \(exit 127\)\)$' "$(last_line)"
is "...exit 2" 2 $RC
# a shell error or a signal on the way must end with 2, never 1 (1 means VIOLATED): the runner with an unset variable expanded
# right after its traps are set (set -u makes that a fatal error)
awk '{ print } /^trap .exit 2. HUP INT TERM$/ { print "echo \"$SOME_UNSET_VARIABLE\"" }' $RUNNER > $T/crash.sh
mkmodel c pass-normal witness-reached broken-violated
OUT=$(cd $T && $SH $T/crash.sh P-3.1 models/c 2>/dev/null); RC=$?
is "a shell error (unset variable under set -u) exits 2, not 1" 2 $RC
is "...with no outcome line" 0 "$(count_outcomes)"
is "...and nothing left in TMPDIR" "" "$(ls -A $T/tmp)"

print "== 7. the output stays inside the executor's window =="
kase legacy - "section 7"
# SYNTHETIC (not captured): the real header and trace format with 60 states and long values, to exercise the path cap
{
  sed -n '1,/^Error: The behavior up to this point is:/p' $FX/captured/normal-violated.out
  awk 'BEGIN {
    for (s = 1; s <= 60; s++) {
      print "State " s ": " (s == 1 ? "<Initial predicate>" : "<Step line 9, col 3 to line 12, col 40 of module Long>")
      print "/\\ note = \"part " s " first"
      print "     second part\""
      v = ""; for (k = 1; k <= 40; k++) v = v (k > 1 ? ", " : "") (s * 1000 + k)
      print "/\\ log = <<" v ">>"
      print "/\\ step = " s
      print "/\\ charges = " (s >= 60 ? 2 : 1)
      print ""
    }
  }'
  print -r -- "3500 states generated, 1200 distinct states found, 40 states left on queue."
  print -r -- "The depth of the complete state graph search is 60."
  print -r -- "Finished in 00s at (2026-11-25 04:44:09)"
} > $T/synth/long-path.out
print 12 > $T/synth/long-path.rc
mkmodel c $T/synth/long-path witness-reached broken-violated
run P-3.1 models/c
is "a 60-state counterexample: VIOLATED" "P-3.1: VIOLATED" "$(last_line)"
is "...exit 1" 1 $RC
(( $(nlines) <= 60 )) && { pass=$((pass+1)); print "PASS: ...fits 60 lines ($(nlines))"; } || { fail=$((fail+1)); print "FAIL: ...$(nlines) lines"; }
(( ${#OUT} <= 4000 )) && { pass=$((pass+1)); print "PASS: ...fits 4000 characters (${#OUT})"; } || { fail=$((fail+1)); print "FAIL: ...${#OUT} characters"; }
check "...says how many states were left out" "... (40 states omitted)" "$OUT"
check "...keeps the first state" "State 1: [Init] " "$OUT"
matches "...keeps the last state right before the outcome" '^State 60: \[Step\] ' "$(line_before_last)"
is "...a continuation line of a value is joined to it" 1 "$(print -r -- "$OUT" | grep -c 'State 2: .*second part')"
is "...no path line is longer than 160 characters" 0 "$(print -r -- "$OUT" | awk 'length($0) > 160' | wc -l | tr -d ' ')"

print "== 8. choosing Java and the jar (fake java, docker and curl on PATH; TLC_CMD unset) =="
kase legacy - "section 8"
mkmodel c pass-normal witness-reached broken-violated
lrun
is "a local java 21: holds" "P-3.1: holds" "$(last_line)"
check "...the header says local java" "with local java" "$OUT"
lacks "...and says nothing of TLC_CMD" "TLC_CMD" "$OUT"
check "...TLC is started as java -XX:+UseParallelGC -cp <jar> tlc2.TLC -workers 1 -metadir states -config ..." "java -XX:+UseParallelGC -cp ${T:A}/fake.jar tlc2.TLC -workers 1 -metadir states -config Normal.cfg Rules" "$CALLS"
lacks "...docker is not used" "docker run" "$CALLS"
lrun FAKE_JAVA_VERSION=1.8.0_292
is "java 1.8 is too old for tla2tools 1.7.4: the container is used" "P-3.1: holds" "$(last_line)"
check "...docker run was called" "docker run" "$CALLS"
check "...the header says container" "in container eclipse-temurin:21.0.13_9-jre-noble" "$OUT"
lrun FAKE_JAVA_VERSION=11.0.2
lacks "java 11 is enough: docker is not used" "docker run" "$CALLS"
lrun FAKE_JAVA_RC=1
check "a java that fails -version (the macOS stub): the container is used" "docker run" "$CALLS"
is "...holds" "P-3.1: holds" "$(last_line)"
lrun TLC_FORCE_CONTAINER=1
check "TLC_FORCE_CONTAINER=1 uses docker although java works" "docker run" "$CALLS"
is "...and does not start java" 0 "$(print -r -- "$CALLS" | grep -c '^java ')"
RUNCALL=$(print -r -- "$CALLS" | grep '^docker run')
check "the container runs with no network" "--network none" "$RUNCALL"
check "...as the calling user" "--user $(id -u):$(id -g)" "$RUNCALL"
check "...with the temp copy mounted at /work" ":/work" "$RUNCALL"
check "...and the jar read-only at /opt/tla2tools.jar" "-v ${T:A}/fake.jar:/opt/tla2tools.jar:ro" "$RUNCALL"
check "...in /work, on the pinned image" "-w /work eclipse-temurin:21.0.13_9-jre-noble java -XX:+UseParallelGC -cp /opt/tla2tools.jar tlc2.TLC -workers 1 -metadir states -config Normal.cfg Rules" "$RUNCALL"
is "...one docker run per TLC run" 3 "$(print -r -- "$RUNCALL" | wc -l | tr -d ' ')"
lacks "...the image is not pulled when it is present" "docker pull" "$CALLS"
lrun TLC_FORCE_CONTAINER=1 FAKE_IMAGE_RC=1
check "...it is pulled when it is absent" "docker pull -q eclipse-temurin:21.0.13_9-jre-noble" "$CALLS"
lrun TLC_FORCE_CONTAINER=1 TLC_IMAGE=example/jre:1
check "TLC_IMAGE replaces the image" "-w /work example/jre:1 java" "$CALLS"
lrun FAKE_JAVA_RC=1 FAKE_DOCKER_RC=1
is "no usable java and no docker: not checked" "P-3.1: NOT CHECKED (no local java (11 or newer) and no docker to run one in)" "$(last_line)"
is "...exit 2" 2 $RC
lacks "...and no checker line, since no checker ran" "tlc-check: checker" "$OUT"
lrun TLC_FORCE_CONTAINER=1 FAKE_DOCKER_RC=1
is "forced container without docker: not checked" "P-3.1: NOT CHECKED (TLC_FORCE_CONTAINER=1 but docker is not available)" "$(last_line)"
lrun TLC_FORCE_CONTAINER=1 FAKE_IMAGE_RC=1 FAKE_PULL_RC=1
matches "an image that cannot be pulled: not checked" '^P-3\.1: NOT CHECKED \(cannot pull the container image eclipse-temurin:21\.0\.13_9-jre-noble\)$' "$(last_line)"
lacks "...no TLC run was started" "docker run" "$CALLS"
OUT=$(cd $T && env -u TLC_CMD PATH=$T/bin:$PATH TLA2TOOLS_JAR=$T/no-such.jar FAKE_CALLS=$T/calls.log FAKE_TLC=$FX/fake-tlc.sh $SH $RUNNER P-3.1 models/c 2>&1); RC=$?
check "a TLA2TOOLS_JAR that is not a file: not checked, saying so" "NOT CHECKED (TLA2TOOLS_JAR is not a file: $T/no-such.jar)" "$OUT"

# the pinned jar: downloaded from the contract URL, sha256-verified, never trusted when it differs
rm -rf $T/cache; mkdir -p $T/cache
lrun TLA2TOOLS_JAR= FAKE_CURL_BODY=$T/junk.jar
matches "no jar in the cache and a download with the wrong bytes: not checked" '^P-3\.1: NOT CHECKED \(the downloaded tla2tools jar does not match sha256 '$PINNED_SHA'\)$' "$(last_line)"
check "...the download came from the contract URL" "curl -fsSL --retry 2 -o $T/cache/tlc/tla2tools-1.7.4.jar.part." "$CALLS"
check "...the URL" "https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar" "$CALLS"
is "...nothing is left in the cache" "" "$(ls -A $T/cache/tlc)"
mkdir -p $T/cache/tlc; cp $T/junk.jar $T/cache/tlc/tla2tools-1.7.4.jar
lrun TLA2TOOLS_JAR=
matches "a cached jar with the wrong checksum: not checked" '^P-3\.1: NOT CHECKED \(.*tla2tools-1\.7\.4\.jar does not match sha256 ' "$(last_line)"
lacks "...and it is not downloaded over" "curl" "$CALLS"
is "...and not deleted" "junk" "$(<$T/cache/tlc/tla2tools-1.7.4.jar)"
print "== 9. a symlink in the model directory cannot redirect a write =="
kase legacy - "section 9"
# The runner writes TLC's output, Witness.cfg and TlcWitnessCheck.tla next to a copy of the model. A link of the same name in
# the model directory must not carry that write to a file outside the copy: the pin is refused, naming the link, before TLC runs.
printf 'precious\n' > $T/victim.log; mkdir -p $T/victimdir; printf 'precious\n' > $T/victimdir/keep.txt
victim_before=$(cksum < $T/victim.log)
for name in tlc.out Witness.cfg TlcWitnessCheck.tla states Rules.tla; do
  mkmodel s pass-normal witness-reached broken-violated
  [[ $name == Rules.tla ]] && rm $T/models/s/Rules.tla
  ln -s $T/victim.log $T/models/s/$name
  run P-3.1 models/s
  is "a symlink named $name: not checked, naming it" "P-3.1: NOT CHECKED ($name in models/s is a symlink or not a regular file; the model directory may hold regular files only)" "$(last_line)"
  is "...exit 2" 2 $RC
  is "...TLC never ran" 0 "$(calls)"
  is "...the file it pointed at is untouched" "$victim_before" "$(cksum < $T/victim.log)"
done
mkmodel s pass-normal witness-reached broken-violated; mkdir $T/models/s/sub; ln -s $T/victimdir $T/models/s/sub/link
run P-3.1 models/s
check "a symlink to a directory, nested: not checked, naming it" "P-3.1: NOT CHECKED (sub/link in models/s is a symlink" "$(last_line)"
is "...its target is untouched" "precious" "$(<$T/victimdir/keep.txt)"
mkmodel s pass-normal witness-reached broken-violated; ln -s $T/does-not-exist $T/models/s/dangling
run P-3.1 models/s
check "a dangling symlink: not checked" "P-3.1: NOT CHECKED (dangling in models/s is a symlink" "$(last_line)"
mkmodel s pass-normal witness-reached broken-violated; mkfifo $T/models/s/pipe
run P-3.1 models/s
check "a fifo: not checked" "P-3.1: NOT CHECKED (pipe in models/s is a symlink or not a regular file" "$(last_line)"
is "...exit 2, and TLC never ran" "2 0" "$RC $(calls)"
is "...and nothing is left in TMPDIR" "" "$(ls -A $T/tmp)"
# regular files that share a generated name are fine: the generated ones replace them in the copy only
mkmodel s pass-normal witness-reached broken-violated
print mine > $T/models/s/tlc.out; print "INVARIANT Mine" > $T/models/s/Witness.cfg; print "not a module" > $T/models/s/TlcWitnessCheck.tla
before=$(cd $T/models/s && find . | LC_ALL=C sort | xargs cksum 2>&1)
run P-3.1 models/s
is "regular files named tlc.out, Witness.cfg and TlcWitnessCheck.tla: holds" "P-3.1: holds" "$(last_line)"
check "...the witness run used the generated config, not the model's own" "INVARIANT NotWitness" "$(<$T/fake.log.witness.cfg)"
lacks "...and not the model's" "Mine" "$(<$T/fake.log.witness.cfg)"
check "...and the generated wrapper" "NotWitness == ~Witness" "$(<$T/fake.log.witness.tla)"
is "...the model directory is unchanged" "$before" "$(cd $T/models/s && find . | LC_ALL=C sort | xargs cksum 2>&1)"
# the model directory itself may be a link: only what is inside it matters
mkmodel s pass-normal witness-reached broken-violated; ln -s $T/models/s $T/models/via-link
run P-3.1 models/via-link
is "a model directory reached through a symlink: holds" "P-3.1: holds" "$(last_line)"

fi

# ---- shared by the groups below: the two-rule model (AtMostOneCharge guarded by UseKey, NoRetryWithoutTimeout guarded by
# UseTimeout), its configs, and the synthetic outputs built at run time from complete captured ones with another exit code
cfg3() { printf '%s\n' 'SPECIFICATION Spec' 'CONSTANTS' "  UseKey = $1" "  UseTimeout = $2" "  MaxAttempts = $3" 'INVARIANTS' '  AtMostOneCharge' '  NoRetryWithoutTimeout'; }
mk2() { # mk2 <what Broken.cfg replays>: model c with the two-rule Normal.cfg; Broken.cfg is Normal.cfg with UseKey off
  mkmodel c pass-normal witness-reached $1
  cfg3 TRUE TRUE 2 > $T/models/c/Normal.cfg; cfg3 FALSE TRUE 2 > $T/models/c/Broken.cfg
}
second() { # second <config name> <what it replays> <UseKey> <UseTimeout> <MaxAttempts>: another broken config in model c
  cfg3 $3 $4 $5 > $T/models/c/$1; print "$1 $2" >> $T/models/c/replay.map
}
synth() { cp $FX/captured/$2.out $T/synth/$1.out; print $3 > $T/synth/$1.rc; }   # synth <name> <captured fixture> <exit code>
synth_empty() { : > $T/synth/$1.out; print $2 > $T/synth/$1.rc; }               # synth_empty <name> <exit code>: TLC printed nothing
# the three checker lines (exact), each once, all before the first "P-3.1:" line
ident() { # ident <mode> <jar line (after "tlc-check: checker jar sha256 ")> <runtime (after "tlc-check: checker runtime ")>
  is "...the mode line, once" 1 "$(occurs "tlc-check: checker mode $1")"
  is "...the jar line, once" 1 "$(occurs "tlc-check: checker jar sha256 $2")"
  is "...the runtime line, once" 1 "$(occurs "tlc-check: checker runtime $3")"
  is "...three checker lines in all" 3 "$(print -r -- "$OUT" | grep -c '^tlc-check: checker ')"
  firstpin=$(print -r -- "$OUT" | grep -n '^P-3\.1:' | head -1 | cut -d: -f1)
  lastid=$(print -r -- "$OUT" | grep -n '^tlc-check: checker ' | tail -1 | cut -d: -f1)
  is "...all before the first line starting P-3.1:" 1 "$(( lastid < firstpin ))"
}

if sel delta; then
print "== 10. delta: a broken config is Normal.cfg with exactly one CONSTANT value changed, and nothing else =="
bad_delta() { # bad_delta <pin> <label> <Broken.cfg text> <reason after "broken config: ">: only the normal and the witness run
  kase delta $1 "$2"
  mkmodel c pass-normal witness-reached broken-violated
  print -r -- "$3" > $T/models/c/Broken.cfg
  run P-3.1 models/c
  is "$2: not checked, saying why" "P-3.1: NOT CHECKED (broken config: $4)" "$(last_line)"
  is "...exit 2" 2 $RC
  is "...refused before any TLC run" 0 "$(calls)"
  is "...one outcome line" 1 "$(count_outcomes)"
}
NORMAL_CFG=$(<$FX/checkout/Normal.cfg)
bad_delta P-2.1 "a Broken.cfg that changes two constants (UseKey and MaxAttempts)" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 3\nINVARIANT AtMostOneCharge' "Broken.cfg changes 2 constants; change exactly one (the guard)"
bad_delta P-2.2 "a Broken.cfg with an extra CONSTRAINT line" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2\nINVARIANT AtMostOneCharge\nCONSTRAINT Bounded' "Broken.cfg differs from Normal.cfg outside its CONSTANTS (CONSTRAINT Bounded)"
bad_delta P-2.2 "a Broken.cfg that checks another rule instead of changing a constant" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2\nINVARIANT AttemptsBounded' "Broken.cfg differs from Normal.cfg outside its CONSTANTS (INVARIANT AttemptsBounded)"
bad_delta P-2.2 "a Broken.cfg without the INVARIANT line" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2' "Broken.cfg differs from Normal.cfg outside its CONSTANTS (a directive is missing)"
bad_delta P-2.3 "a Broken.cfg identical to Normal.cfg" "$NORMAL_CFG" "Broken.cfg is the same as Normal.cfg: it switches no guard off"
bad_delta P-2.3 "a Broken.cfg that is Normal.cfg with other comments and layout" $'\\* nothing changed\nSPECIFICATION   Spec\n(* the bounds *) CONSTANTS UseKey = TRUE\n    MaxAttempts = 2\n\nINVARIANT AtMostOneCharge   \\* the rule' "Broken.cfg is the same as Normal.cfg: it switches no guard off"
bad_delta P-2.4 "a Broken.cfg that drops a constant" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\nINVARIANT AtMostOneCharge' "Broken.cfg drops the constant MaxAttempts"
bad_delta P-2.4 "a Broken.cfg that adds a constant" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2\n  Extra = 1\nINVARIANT AtMostOneCharge' "Broken.cfg adds the constant Extra"

# string literals are one token, internal whitespace included: "a b" and "a  b" are different values
lit() { # lit <pin> <label> <Normal.cfg text> <Broken.cfg text>
  kase delta $1 "$2"
  mkmodel c pass-normal witness-reached broken-violated
  print -r -- "$3" > $T/models/c/Normal.cfg; print -r -- "$4" > $T/models/c/Broken.cfg
  run P-3.1 models/c
}
LN=$'SPECIFICATION Spec\nCONSTANTS\n  UseKey = TRUE\n  MaxAttempts = 2\n  Label = "a b"\nINVARIANT AtMostOneCharge'
lit P-2.5 "Label \"a b\" against \"a  b\" and UseKey changed" "$LN" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2\n  Label = "a  b"\nINVARIANT AtMostOneCharge'
is "a string that differs only inside its quotes is a changed constant: not checked" "P-3.1: NOT CHECKED (broken config: Broken.cfg changes 2 constants; change exactly one (the guard))" "$(last_line)"
is "...exit 2, refused before any TLC run" "2 0" "$RC $(calls)"
lit P-2.5 "only UseKey changed, Label identical" "$LN" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2\n  Label = "a b"\nINVARIANT AtMostOneCharge'
is "the same string and one changed constant: holds" "P-3.1: holds" "$(last_line)"
is "...with the negative control naming UseKey" 1 "$(occurs 'P-3.1: negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)')"
lit P-2.5 "a string holding comment openers and = and <-" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = TRUE\n  Label = "x * y (* z = <- w"\n  MaxAttempts = 2\nINVARIANT AtMostOneCharge' $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  Label = "x * y (* z = <- w"\n  MaxAttempts = 2\nINVARIANT AtMostOneCharge'
is "a string with *, (*, = and <- inside it is read whole: holds" "P-3.1: holds" "$(last_line)"
lit P-2.5 "a string with a tab against the same with a space" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = TRUE\n  Label = "a b"\n  MaxAttempts = 2\nINVARIANT AtMostOneCharge' $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  Label = "a\tb"\n  MaxAttempts = 2\nINVARIANT AtMostOneCharge'
check "a tab is not a space inside a string: two constants changed" "changes 2 constants" "$(last_line)"
lit P-2.5 "an unterminated string in Broken.cfg" "$LN" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2\n  Label = "a b\nINVARIANT AtMostOneCharge'
is "Broken.cfg whose CONSTANTS cannot be read: not checked" "P-3.1: NOT CHECKED (Broken.cfg: cannot read its CONSTANTS)" "$(last_line)"
is "...exit 2, and TLC never ran" "2 0" "$RC $(calls)"
lit P-2.5 "an unterminated string in Normal.cfg" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = TRUE\n  MaxAttempts = 2\n  Label = "a b\nINVARIANT AtMostOneCharge' $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2\n  Label = "a b"\nINVARIANT AtMostOneCharge'
is "Normal.cfg whose CONSTANTS cannot be read: not checked, naming it" "P-3.1: NOT CHECKED (Normal.cfg: cannot read its CONSTANTS)" "$(last_line)"
# The allowlist: inside CONSTANT(S) only blank lines, full-line \* comments and one plain "Name = value" per line are read; any other
# form is refused before any TLC run, naming the line (the guard cannot tell what a <- or [Module] override does).
GTAIL='models needing <- or [Module] overrides are refused by design'
grammar() { # grammar <pin> <label> <Broken.cfg text> <expected "line N (shown): what">: refused in the preflight, before any TLC run
  kase delta $1 "$2"
  mkmodel c pass-normal witness-reached broken-violated
  print -r -- "$3" > $T/models/c/Broken.cfg
  run P-3.1 models/c
  is "$2: not checked, naming the line and what is refused" "P-3.1: NOT CHECKED (broken config: Broken.cfg $4; $GTAIL)" "$(last_line)"
  is "...exit 2" 2 $RC
  is "...refused before any TLC run" 0 "$(calls)"
}
kase delta P-2.4 "the one-constant change in an old layout: two bindings and a trailing comment on the CONSTANTS line"
mkmodel c pass-normal witness-reached broken-violated
cat > $T/models/c/Broken.cfg <<'EOF2'
\* Normal.cfg with the guard switched off
SPECIFICATION   Spec
(* all the bounds on one line *)
CONSTANTS UseKey = FALSE MaxAttempts = 2   \* the guard is off

INVARIANT AtMostOneCharge   \* the rule
EOF2
run P-3.1 models/c
is "two bindings and a trailing comment on one CONSTANTS line: not checked, naming the line" "P-3.1: NOT CHECKED (broken config: Broken.cfg line 4 (CONSTANTS UseKey = FALSE MaxAttempts ...): a trailing comment; $GTAIL)" "$(last_line)"
is "...exit 2 and TLC never ran" "2 0" "$RC $(calls)"
kase delta P-2.4 "the one-constant change in other layouts built from the accepted forms"
mkmodel c pass-normal witness-reached broken-violated
cat > $T/models/c/Broken.cfg <<'EOF2'
\* Normal.cfg with the guard switched off
SPECIFICATION   Spec
(* the bounds, outside the constants *)

CONSTANTS
   \* the guard is off
  MaxAttempts   =   2

        UseKey=FALSE
INVARIANT AtMostOneCharge   \* the rule
EOF2
run P-3.1 models/c
is "full-line comments, blank lines, spacing and another order, one constant changed: holds" "P-3.1: holds" "$(last_line)"
is "...exit 0 and 3 TLC runs" "0 3" "$RC $(calls)"
is "...with the negative control naming UseKey" 1 "$(occurs 'P-3.1: negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)')"
grammar P-2.4 "a Broken.cfg that overrides a constant with <- in a module" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts <- [Checkout] OtherAttempts\n  MaxAttempts = 2\nINVARIANT AtMostOneCharge' "line 4 (MaxAttempts <- [Checkout] OtherAttempts): a <- substitution"
grammar P-2.4 "a Broken.cfg that scopes a value to a module with [Module] and no <-" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = [Checkout] 2\nINVARIANT AtMostOneCharge' "line 4 (MaxAttempts = [Checkout] 2): a [Module] scope"
grammar P-2.5 "a Broken.cfg with two bindings on one line" $'SPECIFICATION Spec\nCONSTANTS UseKey = FALSE MaxAttempts = 2\nINVARIANT AtMostOneCharge' "line 2 (CONSTANTS UseKey = FALSE MaxAttempts = 2): two bindings on one line"
grammar P-2.5 "a Broken.cfg that binds a constant twice" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2\n  MaxAttempts = 3\nINVARIANT AtMostOneCharge' "line 5 (MaxAttempts = 3): MaxAttempts is bound twice"
grammar P-2.5 "a Broken.cfg with an inline directive after a constant" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE CHECK_DEADLOCK FALSE\n  MaxAttempts = 2\nINVARIANT AtMostOneCharge' "line 3 (UseKey = FALSE CHECK_DEADLOCK FALSE): an inline directive keyword (CHECK_DEADLOCK)"
grammar P-2.5 "a Broken.cfg with a (* block comment inside CONSTANTS" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  (* the bounds *)\n  MaxAttempts = 2\nINVARIANT AtMostOneCharge' "line 4 ((* the bounds *)): a (* block comment"
VALUE_TAIL='a value outside the allowed forms'
# the value of a binding is an allowlist (an integer, TRUE/FALSE, a name that is no cfg keyword, a "string" without a quote, backslash
# or brace, or a flat set of those, and nothing after it): text whose tokens this reader and the TLC lexer could split differently is refused
grammar P-2.5 "a Broken.cfg whose set literal runs into a directive: {FALSE}CHECK_DEADLOCK FALSE" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = {FALSE}CHECK_DEADLOCK FALSE\n  MaxAttempts = 2\nINVARIANT AtMostOneCharge' "line 3 (UseKey = {FALSE}CHECK_DEADLOCK FALSE): $VALUE_TAIL"
grammar P-2.5 "a Broken.cfg whose integer runs into a directive: 1INVARIANT X" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 1INVARIANT X\nINVARIANT AtMostOneCharge' "line 4 (MaxAttempts = 1INVARIANT X): $VALUE_TAIL"
grammar P-2.5 "a Broken.cfg whose string runs into a directive: \"a\"PROPERTY P" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2\n  Label = "a"PROPERTY P\nINVARIANT AtMostOneCharge' "line 5 (Label = \"a\"PROPERTY P): an inline directive keyword (PROPERTY)"
grammar P-2.4 "a Broken.cfg with a nested set {{1}}" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = {{1}}\nINVARIANT AtMostOneCharge' "line 4 (MaxAttempts = {{1}}): $VALUE_TAIL"
grammar P-2.4 "a Broken.cfg whose value is followed by a trailing token" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2 3\nINVARIANT AtMostOneCharge' "line 4 (MaxAttempts = 2 3): $VALUE_TAIL"
grammar P-2.4 "a Broken.cfg with a backslash inside a string" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2\n  Label = "a\\\\b"\nINVARIANT AtMostOneCharge' "line 5 (Label = \"a\\\\b\"): $VALUE_TAIL"
kase delta P-2.5 "a Normal.cfg that overrides a constant is refused before any TLC run"
mkmodel c pass-normal witness-reached broken-violated
printf '%s\n' 'SPECIFICATION Spec' 'CONSTANTS' '  UseKey = TRUE' '  MaxAttempts <- [Checkout] OtherAttempts' 'INVARIANT AtMostOneCharge' > $T/models/c/Normal.cfg
run P-3.1 models/c
is "a <- in Normal.cfg: not checked, naming the line" "P-3.1: NOT CHECKED (Normal.cfg line 4 (MaxAttempts <- [Checkout] OtherAttempts): a <- substitution; $GTAIL)" "$(last_line)"
is "...exit 2 and TLC never ran" "2 0" "$RC $(calls)"
kase delta P-2.4 "constants in another order, one per CONSTANT line, no spaces around ="
mkmodel c pass-normal witness-reached broken-violated
printf '%s\n' 'SPECIFICATION Spec' 'CONSTANT MaxAttempts=2' 'CONSTANT UseKey=FALSE' 'INVARIANT' '  AtMostOneCharge' > $T/models/c/Broken.cfg
run P-3.1 models/c
is "...constants in another order, one per CONSTANT line, no spaces around =: holds" "P-3.1: holds" "$(last_line)"

# the second rule's own broken config is held to the same rule
dsecond() { # dsecond <label> <extra text after the config> <UseTimeout> <MaxAttempts>
  kase delta P-2.7 "$1"
  mk2 broken-violated; second Broken.NoRetryWithoutTimeout.cfg broken-second-rule-violated TRUE $3 $4
  [[ -z $2 ]] || print -r -- "$2" >> $T/models/c/Broken.NoRetryWithoutTimeout.cfg
  run P-3.1 models/c
}
dsecond "a Broken.NoRetryWithoutTimeout.cfg that changes UseTimeout and MaxAttempts" "" FALSE 3
is "two constants in the second rule's config: not checked, with the file named" "P-3.1: NOT CHECKED (Broken.NoRetryWithoutTimeout.cfg: Broken.NoRetryWithoutTimeout.cfg changes 2 constants; change exactly one (the guard))" "$(last_line)"
is "...exit 2, refused in the preflight: TLC never ran" "2 0" "$RC $(calls)"
dsecond "a Broken.NoRetryWithoutTimeout.cfg with an extra CONSTRAINT line" "CONSTRAINT Bounded" FALSE 2
check "an extra directive in the second rule's config: not checked" "Broken.NoRetryWithoutTimeout.cfg differs from Normal.cfg outside its CONSTANTS" "$(last_line)"
is "...exit 2, refused in the preflight: TLC never ran" "2 0" "$RC $(calls)"

kase delta P-2.6 "--only is strict"
SELF=${0:A}
out=$(zsh $SELF --only nosuch 2>&1); rc=$?
is "--only nosuch exits 1" 1 $rc
check "...naming the unknown group" "unknown group nosuch" "$out"
out=$(zsh $SELF --only 2>&1); rc=$?
is "--only without a group exits 1" 1 $rc
out=$(RT_RUNNER=/some/runner.sh zsh $SELF --only nosuch 2>&1)
is "an RT_RUNNER override is announced as the first line" "test-tlc-check: overrides in effect: RT_TD=${RT_TD:-} RT_RUNNER=/some/runner.sh" "${out%%$'\n'*}"

kase delta P-2.6 "--only delta prints how many cases it ran"
if [[ -z ${TLCT_NESTED:-} ]]; then
  # a second, private run of this group (its own scratch root); the nested run skips this case's assertions
  NOUT=$(env -u RT_RUNNER RT_TD=$TD TLCT_NESTED=1 TLC_CHECK_ROOT=$T/nested-delta zsh $SELF --only delta 2>&1); NRC=$?
  is "--only delta exits 0" 0 $NRC
  matches "...and prints 'delta: <n> cases run' with n at least 9" '(^|'$'\n'')delta: ([9]|[1-9][0-9]+) cases run('$'\n'')' "$NOUT"
  is "...it ran every case the group declares" "delta: ${DECLARED[delta]} cases run" "$(print -r -- "$NOUT" | grep -E '^delta: [0-9]+ cases run')"
  rm -rf $T/nested-delta
fi
fi

if sel per-rule; then
print "== 11. per-rule: every rule has a negative control of its own =="
kase per-rule P-3.1 "the second rule has no broken config"
mk2 broken-violated
run P-3.1 models/c
is "two rules, Broken.cfg violates AtMostOneCharge, no Broken.NoRetryWithoutTimeout.cfg: exit 2" 2 $RC
is "...not checked, naming the rule and the file to add" "P-3.1: NOT CHECKED (no broken config violates NoRetryWithoutTimeout: add Broken.NoRetryWithoutTimeout.cfg (Normal.cfg with the guard of NoRetryWithoutTimeout switched off))" "$(last_line)"
is "...refused from the files alone: TLC never ran (two rules lack a file, Broken.cfg covers at most one)" 0 "$(calls)"
is "...exactly one outcome line" 1 "$(count_outcomes)"
lacks "...and no line says holds" ": holds" "$OUT"
is "...and no negative control is credited" 0 "$(print -r -- "$OUT" | grep -c 'negative control:')"

kase per-rule P-3.2 "both rules have a negative control"
mk2 broken-violated; second Broken.NoRetryWithoutTimeout.cfg broken-second-rule-violated TRUE FALSE 2
run P-3.1 models/c
is "two rules, a negative control for each: holds" "P-3.1: holds" "$(last_line)"
is "...exit 0" 0 $RC
is "...TLC ran 4 times" 4 "$(calls)"
is "...the fourth run is on the second rule's own config" 1 "$(print -r -- "$(<$T/fake.log)" | sed -n 4p | grep -c 'args=-workers 1 -metadir states -config Broken.NoRetryWithoutTimeout.cfg Rules ')"
is "...the first negative control is credited to Broken.cfg and the constant that differs" 1 "$(occurs 'P-3.1: negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)')"
is "...the second to its own config and constant" 1 "$(occurs 'P-3.1: negative control: NoRetryWithoutTimeout <- Broken.NoRetryWithoutTimeout.cfg (constant UseTimeout)')"
is "...exactly two negative control lines" 2 "$(print -r -- "$OUT" | grep -c 'negative control:')"
is "...exactly one outcome line" 1 "$(count_outcomes)"

kase per-rule P-3.3 "the second rule's config violates the first rule"
mk2 broken-violated; second Broken.NoRetryWithoutTimeout.cfg broken-violated TRUE FALSE 2
run P-3.1 models/c
is "Broken.NoRetryWithoutTimeout.cfg that reports AtMostOneCharge: exit 2" 2 $RC
check "...not checked, naming both rules" "NOT CHECKED (Broken.NoRetryWithoutTimeout.cfg violates AtMostOneCharge, not NoRetryWithoutTimeout)" "$(last_line)"
matches "...its counterexample path comes last before the outcome" '^State [0-9]+: ' "$(line_before_last)"
is "...TLC ran 4 times, one outcome line" "4 1" "$(calls) $(count_outcomes)"

kase per-rule P-3.3 "the second rule's config passes clean"
mk2 broken-violated; second Broken.NoRetryWithoutTimeout.cfg broken-clean TRUE FALSE 2
run P-3.1 models/c
is "Broken.NoRetryWithoutTimeout.cfg that passes clean: exit 2" 2 $RC
matches "...not checked: it does not violate NoRetryWithoutTimeout" '^P-3\.1: NOT CHECKED \(Broken\.NoRetryWithoutTimeout\.cfg does not violate NoRetryWithoutTimeout \(30 distinct states, no error\)\)$' "$(last_line)"

kase per-rule P-3.3 "the second rule's config deadlocks"
mk2 broken-violated; second Broken.NoRetryWithoutTimeout.cfg broken-deadlock TRUE FALSE 2
run P-3.1 models/c
is "Broken.NoRetryWithoutTimeout.cfg that deadlocks: exit 2" 2 $RC
check "...not checked: a deadlock is no violation of the rule" "NOT CHECKED (Broken.NoRetryWithoutTimeout.cfg: deadlock reached, no rule violation)" "$(last_line)"

kase per-rule P-3.3 "the second rule's config is Normal.cfg"
mk2 broken-violated; second Broken.NoRetryWithoutTimeout.cfg broken-second-rule-violated TRUE TRUE 2
run P-3.1 models/c
is "Broken.NoRetryWithoutTimeout.cfg that is Normal.cfg: exit 2" 2 $RC
check "...not checked: it switches no guard off" "is the same as Normal.cfg" "$(last_line)"
check "...and names the file" "Broken.NoRetryWithoutTimeout.cfg" "$(last_line)"
is "...refused in the preflight: TLC never ran" 0 "$(calls)"

kase per-rule P-3.2 "Broken.cfg violates the second rule, the first rule has its own file: the one rule without a file is covered by Broken.cfg"
mk2 broken-second-rule-violated; second Broken.AtMostOneCharge.cfg broken-violated FALSE TRUE 2
run P-3.1 models/c
is "two rules, a file for AtMostOneCharge only, Broken.cfg violates NoRetryWithoutTimeout: holds" "P-3.1: holds" "$(last_line)"
is "...exit 0, TLC ran 4 times" "0 4" "$RC $(calls)"
is "...Broken.cfg is credited with the rule that has no file" 1 "$(occurs 'P-3.1: negative control: NoRetryWithoutTimeout <- Broken.cfg (constant UseKey)')"
is "...and the file with its own rule" 1 "$(occurs 'P-3.1: negative control: AtMostOneCharge <- Broken.AtMostOneCharge.cfg (constant UseKey)')"

kase per-rule P-3.3 "the rule without a file is NoRetryWithoutTimeout but Broken.cfg violates AtMostOneCharge: refused when it runs"
mk2 broken-violated; second Broken.AtMostOneCharge.cfg broken-violated FALSE TRUE 2
run P-3.1 models/c
is "Broken.cfg reports the rule that has its own file, not the one without: exit 2" 2 $RC
is "...not checked, naming both rules" "P-3.1: NOT CHECKED (broken config violates AtMostOneCharge, not NoRetryWithoutTimeout)" "$(last_line)"
is "...TLC ran 3 times (normal, witness, broken), one outcome line" "3 1" "$(calls) $(count_outcomes)"
is "...and no negative control is credited" 0 "$(print -r -- "$OUT" | grep -c 'negative control:')"

kase per-rule P-3.1 "...and with no file for either rule the second rule is named, before any TLC run"
mk2 broken-second-rule-violated
run P-3.1 models/c
is "no Broken.<rule>.cfg for either rule: names the second rule (Broken.cfg is left the first)" "P-3.1: NOT CHECKED (no broken config violates NoRetryWithoutTimeout: add Broken.NoRetryWithoutTimeout.cfg (Normal.cfg with the guard of NoRetryWithoutTimeout switched off))" "$(last_line)"
is "...TLC never ran" 0 "$(calls)"

kase per-rule P-3.2 "a file for a rule Broken.cfg already violates is never run"
mk2 broken-violated; second Broken.NoRetryWithoutTimeout.cfg broken-second-rule-violated TRUE FALSE 2; second Broken.AtMostOneCharge.cfg broken-clean FALSE TRUE 2
run P-3.1 models/c
is "an extra Broken.AtMostOneCharge.cfg for a rule Broken.cfg already violates: holds" "P-3.1: holds" "$(last_line)"
is "...and it is not run (4 TLC runs)" 4 "$(calls)"

kase per-rule P-3.1 "one rule only"
mkmodel c pass-normal witness-reached broken-violated
run P-3.1 models/c
is "one rule: 3 TLC runs and one negative control line" "3 1" "$(calls) $(print -r -- "$OUT" | grep -c 'negative control:')"
check "...it names Broken.cfg and the constant that differs" "P-3.1: negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)" "$OUT"

kase per-rule P-3.1 "a normal run that violates the rule is VIOLATED before any broken run (Broken.cfg is a valid one-constant delta)"
mkmodel c normal-violated witness-reached broken-violated
run P-3.1 models/c
is "Normal.cfg violated in its normal run: VIOLATED" "P-3.1: VIOLATED" "$(last_line)"
is "...exit 1" 1 $RC
is "...one TLC run, no complaint about the broken config" "1 0" "$(calls) $(print -r -- "$OUT" | grep -c 'differs from Normal.cfg\|same as Normal.cfg')"
matches "...with the counterexample path before the outcome" '^State [0-9]+: ' "$(line_before_last)"

kase per-rule P-3.4 "--only per-rule prints how many cases it ran"
if [[ -z ${TLCT_NESTED:-} ]]; then
  # a second, private run of this group (its own scratch root); the nested run skips this case's assertions
  NOUT=$(env -u RT_RUNNER RT_TD=$TD TLCT_NESTED=1 TLC_CHECK_ROOT=$T/nested-per-rule zsh $SELF --only per-rule 2>&1); NRC=$?
  is "--only per-rule exits 0" 0 $NRC
  matches "...and prints '<group>: <n> cases run' with n at least 3" '(^|'$'\n'')per-rule: ([3-9]|[1-9][0-9]+) cases run('$'\n'')' "$NOUT"
  is "...it ran every case the group declares" "per-rule: ${DECLARED[per-rule]} cases run" "$(print -r -- "$NOUT" | grep -E '^per-rule: [0-9]+ cases run')"
  rm -rf $T/nested-per-rule
fi
fi

if sel finished; then
print "== 12. finished: a run is decided only when TLC finished and its exit code agrees with its output =="
# SYNTHETIC rows (marked in captured/README.md): the outputs are real, cut or given an exit code TLC did not give
export XGROUP=finished
#      label                                                  normal               witness           broken            exit runs outcome
XPIN=P-5.1 expect "a clean normal run that exits 1 (clean-nonzero-exit)"  clean-nonzero-exit witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC output \(clean\) and exit 1 disagree\)$'
XPIN=P-5.2 expect "a complete normal run killed after it printed (signal-exit, exit 143)" signal-exit witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC was interrupted \(exit 143\)\)$'
synth_empty empty143 143; synth_empty empty137 137
XPIN=P-5.2 expect "TLC printed nothing and was killed (exit 143): interrupted, not 'no output'" $T/synth/empty143 witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC was interrupted \(exit 143\)\)$'
XPIN=P-5.2 expect "a normal run cut before its verdict (unfinished-clean)" unfinished-clean witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC did not finish'
XPIN=P-5.2 expect "a normal run with a verdict and states but no footer (unfinished-footer)" unfinished-footer witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC did not finish \(no "Finished in" line\)\)$'
XPIN=P-5.2 expect "a witness run cut after its violation (unfinished-violation): the witness never counts" pass-normal unfinished-violation broken-violated 2 2 '^P-3\.1: NOT CHECKED \(witness never reached: TLC did not finish \(no "Finished in" line\)\)$'
XPIN=P-5.2 expect "a broken run cut after its violation (unfinished-violation)" pass-normal witness-reached unfinished-violation 2 3 '^P-3\.1: NOT CHECKED \(broken config: TLC did not finish \(no "Finished in" line\)\)$'
XPIN=P-5.2 expect "a normal run cut after its violation (unfinished-violation): not VIOLATED" unfinished-violation witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC did not finish'
check "the fixtures are what the README says: unfinished-footer keeps the clean marker and no Finished in line" "No error has been found" "$(<$FX/captured/unfinished-footer.out)"
is "...it has no 'Finished in' line (a 'Finished computing initial states' line is not one)" 0 "$(grep -c '^Finished in ' $FX/captured/unfinished-footer.out)"
is "...unfinished-clean has no verdict line" 0 "$(grep -c 'Model checking completed' $FX/captured/unfinished-clean.out)"
is "...unfinished-violation keeps its violation and has no footer" "1 0" "$(grep -c '^Error: Invariant NotWitness is violated' $FX/captured/unfinished-violation.out) $(grep -c '^Finished in ' $FX/captured/unfinished-violation.out)"
is "...their exit codes, and signal-exit's and clean-nonzero-exit's" "0 0 12 143 1" "$(<$FX/captured/unfinished-clean.rc) $(<$FX/captured/unfinished-footer.rc) $(<$FX/captured/unfinished-violation.rc) $(<$FX/captured/signal-exit.rc) $(<$FX/captured/clean-nonzero-exit.rc)"
cmp -s $FX/captured/pass-normal.out $FX/captured/signal-exit.out && ok "signal-exit and clean-nonzero-exit are pass-normal's output" || no "signal-exit is pass-normal's output" "differs" ""

# the same complete outputs with an exit code that does not belong to them
synth pass-rc1 pass-normal 1
synth pass-rc143 pass-normal 143
synth witness-clean-rc1 witness-unreached 1
synth broken-clean-rc1 broken-clean 1
synth witness-viol-rc1 witness-reached 1
synth broken-viol-rc1 broken-violated 1
synth normal-viol-rc11 normal-violated 11
synth normal-dead-rc12 normal-deadlock 12
synth normal-viol-rc137 normal-violated 137
XPIN=P-5.1 expect "a clean normal run that exits 1" $T/synth/pass-rc1 witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC output \(clean\) and exit 1 disagree\)$'
XPIN=P-5.2 expect "a clean normal run that exits 143 (killed)" $T/synth/pass-rc143 witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC was interrupted \(exit 143\)\)$'
XPIN=P-5.1 expect "a clean witness run that exits 1" pass-normal $T/synth/witness-clean-rc1 broken-violated 2 2 '^P-3\.1: NOT CHECKED \(witness never reached: TLC output \(clean\) and exit 1 disagree\)$'
XPIN=P-5.1 expect "a clean broken run that exits 1" pass-normal witness-reached $T/synth/broken-clean-rc1 2 3 '^P-3\.1: NOT CHECKED \(broken config: TLC output \(clean\) and exit 1 disagree\)$'
XPIN=P-5.7 expect "a complete witness violation that exits 1" pass-normal $T/synth/witness-viol-rc1 broken-violated 2 2 '^P-3\.1: NOT CHECKED \(witness never reached: TLC output \(violated\) and exit 1 disagree\)$'
XPIN=P-5.7 expect "a complete broken violation that exits 1" pass-normal witness-reached $T/synth/broken-viol-rc1 2 3 '^P-3\.1: NOT CHECKED \(broken config: TLC output \(violated\) and exit 1 disagree\)$'
XPIN=P-5.7 expect "a violation that exits 11 (the deadlock code)" $T/synth/normal-viol-rc11 witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC output \(violated\) and exit 11 disagree\)$'
XPIN=P-5.7 expect "a deadlock that exits 12 (the violation code)" $T/synth/normal-dead-rc12 witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC output \(deadlock\) and exit 12 disagree\)$'
XPIN=P-5.2 expect "a complete violation of a run killed with SIGKILL (exit 137): interrupted" $T/synth/normal-viol-rc137 witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC was interrupted \(exit 137\)\)$'
check "the exit-1 fixture is the same output as a clean run" "No error has been found" "$(<$T/synth/pass-rc1.out)"
is "...the real fixture exits 0" 0 "$(<$FX/captured/pass-normal.rc)"

kase finished P-5.2 "TLC could not be started"
mkmodel c pass-normal witness-reached broken-violated
OUT=$(cd $T && TLC_CMD=/nonexistent/tlc $SH $RUNNER P-3.1 models/c 2>&1); RC=$?
matches "a TLC_CMD that does not exist: could not be started, exit 127" '^P-3\.1: NOT CHECKED \(normal config: TLC could not be started \(exit 127\)\)$' "$(last_line)"
is "...exit 2" 2 $RC
: > $T/notexec; chmod 644 $T/notexec
OUT=$(cd $T && TLC_CMD=$T/notexec $SH $RUNNER P-3.1 models/c 2>&1); RC=$?
matches "a TLC_CMD that is not executable: could not be started, exit 126" '^P-3\.1: NOT CHECKED \(normal config: TLC could not be started \(exit 126\)\)$' "$(last_line)"
is "...exit 2" 2 $RC

XPIN=P-5.2 expect "a parse error (exit 150)" parse-error witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: Parsing or semantic analysis failed\. - Encountered'
is "...the fixture exits 150" 150 "$(<$FX/captured/parse-error.rc)"
XPIN=P-5.2 expect "a configuration error (exit 255)" pass-normal witness-reached broken-cfg-error 2 3 '^P-3\.1: NOT CHECKED \(broken config: TLC threw an unexpected exception\. - .*configuration file'
is "...the fixture exits 255" 255 "$(<$FX/captured/broken-cfg-error.rc)"
XPIN=P-5.2 expect "zero states" zero-states witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC explored 0 states\)$'
XPIN=P-5.2 expect "a deadlock (exit 11)" normal-deadlock witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: deadlock reached\)$' path
unset XGROUP
fi

if sel evidence; then
print "== 13. evidence: TLC_EVIDENCE_DIR gets each run's raw output, written in place, and its exit code =="
EV=$T/evidence
evdir() { rm -rf $EV; export TLC_EVIDENCE_DIR=$EV; }       # evdir: a fresh evidence dir for the next run
evlist() { ls $EV 2>/dev/null | LC_ALL=C sort | tr '\n' ' ' | sed 's/ $//'; }
kase evidence P-6.2 "a passing run keeps the three runs"
mkmodel c pass-normal witness-reached broken-violated
before=$(snapshot $T/models/c)
evdir; run P-3.1 models/c; unset TLC_EVIDENCE_DIR
is "TLC_EVIDENCE_DIR on a passing run: holds" "P-3.1: holds" "$(last_line)"
is "...it holds exactly the three runs' output and exit code files" "P-3.1.broken.out P-3.1.broken.rc P-3.1.normal.out P-3.1.normal.rc P-3.1.witness.out P-3.1.witness.rc" "$(evlist)"
cmp -s $FX/captured/pass-normal.out $EV/P-3.1.normal.out; is "...normal.out is the captured pass-normal.out, byte for byte" 0 $?
cmp -s $FX/captured/witness-reached.out $EV/P-3.1.witness.out; is "...witness.out is witness-reached.out" 0 $?
cmp -s $FX/captured/broken-violated.out $EV/P-3.1.broken.out; is "...broken.out is broken-violated.out" 0 $?
is "...the exit codes are 0, 12, 12" "0 12 12" "$(<$EV/P-3.1.normal.rc) $(<$EV/P-3.1.witness.rc) $(<$EV/P-3.1.broken.rc)"
is "...each run is announced once, in order" "P-3.1: evidence normal|P-3.1: evidence witness|P-3.1: evidence broken" "$(print -r -- "$OUT" | grep '^P-3\.1: evidence ' | tr '\n' '|' | sed 's/|$//')"
is "...the model directory is unchanged" "$before" "$(snapshot $T/models/c)"
is "...nothing is left in TMPDIR" "" "$(ls -A $T/tmp)"
is "...stdout without the evidence lines is what a run without TLC_EVIDENCE_DIR prints" "$(run P-3.1 models/c; print -r -- "$OUT")" "$(print -r -- "$OUT" | grep -v '^P-3\.1: evidence ')"
rm -rf $EV; run P-3.1 models/c
is "no TLC_EVIDENCE_DIR: nothing is kept, no evidence line" "no 0" "$([[ -e $EV ]] && print yes || print no) $(print -r -- "$OUT" | grep -c 'evidence')"

kase evidence P-6.2 "the second rule's negative control is kept under its own name"
mk2 broken-violated; second Broken.NoRetryWithoutTimeout.cfg broken-second-rule-violated TRUE FALSE 2
evdir; run P-3.1 models/c; unset TLC_EVIDENCE_DIR
is "two rules with evidence: holds" "P-3.1: holds" "$(last_line)"
is "...four runs, four pairs of files" "P-3.1.broken.NoRetryWithoutTimeout.out P-3.1.broken.NoRetryWithoutTimeout.rc P-3.1.broken.out P-3.1.broken.rc P-3.1.normal.out P-3.1.normal.rc P-3.1.witness.out P-3.1.witness.rc" "$(evlist)"
cmp -s $FX/captured/broken-second-rule-violated.out $EV/P-3.1.broken.NoRetryWithoutTimeout.out; is "...broken.NoRetryWithoutTimeout.out is broken-second-rule-violated.out" 0 $?
is "...with its exit code" "12" "$(<$EV/P-3.1.broken.NoRetryWithoutTimeout.rc)"
cmp -s $FX/captured/broken-violated.out $EV/P-3.1.broken.out; is "...and broken.out is still Broken.cfg's" 0 $?
is "...the run is announced" 1 "$(occurs 'P-3.1: evidence broken.NoRetryWithoutTimeout')"

kase evidence P-6.2 "a violated run keeps its output and prints the path last"
mkmodel c normal-violated witness-reached broken-violated
evdir; run P-3.1 models/c; unset TLC_EVIDENCE_DIR
is "a violated normal run: VIOLATED, exit 1" "P-3.1: VIOLATED 1" "$(last_line) $RC"
matches "...the counterexample path is still the line before the outcome" '^State [0-9]+: ' "$(line_before_last)"
is "...one pair of files, rc 12, byte-identical" "P-3.1.normal.out P-3.1.normal.rc 12" "$(evlist) $(<$EV/P-3.1.normal.rc)"
cmp -s $FX/captured/normal-violated.out $EV/P-3.1.normal.out; is "...normal.out is normal-violated.out" 0 $?

kase evidence P-6.2 "three pins, one directory, a run that is not decided"
mkmodel v normal-violated witness-reached broken-violated
mkmodel a clean-nonzero-exit witness-reached broken-violated
mkmodel b pass-normal witness-reached broken-violated
evdir; run P-3.1 models/v P-3.2 models/a P-3.10 models/b; unset TLC_EVIDENCE_DIR
is "three pins in one directory: exit 1 (one VIOLATED)" 1 $RC
is "...the violated pin kept its one run, the exit-1 pin one run, the passing pin three" "P-3.1.normal.out P-3.1.normal.rc P-3.10.broken.out P-3.10.broken.rc P-3.10.normal.out P-3.10.normal.rc P-3.10.witness.out P-3.10.witness.rc P-3.2.normal.out P-3.2.normal.rc" "$(evlist)"
is "...the clean run that exited 1 is kept with that exit code" "1" "$(<$EV/P-3.2.normal.rc)"
cmp -s $FX/captured/pass-normal.out $EV/P-3.2.normal.out; is "...and with its complete output" 0 $?
is "...the violated run is kept with TLC's exit code 12" "12" "$(<$EV/P-3.1.normal.rc)"

kase evidence P-5.3 "the output is written in place while TLC runs"
mkdir -p $T/bin
cat > $T/bin/inplace-tlc <<'EOF2'
#!/bin/sh
# prints a marker, then notes what the evidence directory holds while this TLC is still running, then replays a fixture
echo "midrun-marker"
{ printf 'files: '; ls "$TLC_EVIDENCE_DIR" | tr '\n' ' '; printf 'marker lines: %s\n' "$(grep -c midrun-marker "$TLC_EVIDENCE_DIR/P-3.1.normal.out")"; } >> "$MID_LOG"
exec "$FAKE_TLC" "$@"
EOF2
chmod +x $T/bin/inplace-tlc
mkmodel c pass-normal witness-reached broken-violated
rm -f $T/mid.log; evdir; saved=$TLC_CMD
export TLC_CMD=$T/bin/inplace-tlc MID_LOG=$T/mid.log FAKE_TLC=$FX/fake-tlc.sh
run P-3.1 models/c
export TLC_CMD=$saved; unset TLC_EVIDENCE_DIR MID_LOG FAKE_TLC
is "a run that prints a marker first: holds" "P-3.1: holds" "$(last_line)"
is "while the normal run is still going its .out already holds the marker and its .rc does not exist" "files: P-3.1.normal.out marker lines: 1" "$(sed -n 1p $T/mid.log)"
is "...while the witness run is going the normal run's two files are complete and the witness .out exists" "files: P-3.1.normal.out P-3.1.normal.rc P-3.1.witness.out marker lines: 1" "$(sed -n 2p $T/mid.log)"

kase evidence P-5.3 "a runner killed mid-run leaves the partial output"
cat > $T/bin/kill-runner-tlc <<'EOF2'
#!/bin/sh
# writes the first 512 bytes of pass-normal.out, then SIGKILLs the runner itself: the outermost ancestor whose command line is
# `... tlc-check.sh P-<n>...` (the runner's own subshells carry the same command line)
head -c 512 "$FAKE_FIXTURES/pass-normal.out"
p=$$; target=""
while [ "$p" -gt 1 ]; do
  cmd=$(ps -o command= -p "$p" 2>/dev/null)
  case $cmd in
    *"tlc-check.sh P-"*) target=$p ;;
    *) [ -z "$target" ] || break ;;
  esac
  p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
  [ -n "$p" ] || break
done
[ -n "$target" ] || { echo "kill-runner-tlc: found no runner above pid $$" >&2; exit 98; }
kill -9 "$target"
EOF2
chmod +x $T/bin/kill-runner-tlc
mkmodel c pass-normal witness-reached broken-violated
evdir; saved=$TLC_CMD; export TLC_CMD=$T/bin/kill-runner-tlc
run P-3.1 models/c
export TLC_CMD=$saved; unset TLC_EVIDENCE_DIR
sleep 1
is "the runner is killed by SIGKILL: exit 137" 137 $RC
is "...no outcome line" 0 "$(count_outcomes)"
head -c 512 $FX/captured/pass-normal.out > $T/first512
cmp -s $T/first512 $EV/P-3.1.normal.out; is "...normal.out is exactly the 512 bytes written before the kill" 0 $?
is "...no exit code file: TLC never returned" "P-3.1.normal.out" "$(evlist)"
rm -rf $T/tmp/tlc-check.*   # a SIGKILLed runner cannot clean up after itself

kase evidence P-5.6 "an exit code that cannot be written is reported, and the run goes on"
cat > $T/bin/rcdir-tlc <<'EOF2'
#!/bin/sh
# on the broken run, makes a directory where the exit code file will go, then replays
case " $* " in *" Broken.cfg "*) mkdir "$TLC_EVIDENCE_DIR/P-3.1.broken.rc" ;; esac
exec "$FAKE_TLC" "$@"
EOF2
chmod +x $T/bin/rcdir-tlc
mkmodel c pass-normal witness-reached broken-violated
evdir; saved=$TLC_CMD; export TLC_CMD=$T/bin/rcdir-tlc FAKE_TLC=$FX/fake-tlc.sh
run P-3.1 models/c
export TLC_CMD=$saved; unset TLC_EVIDENCE_DIR FAKE_TLC
is "a .rc that cannot be written: the line says so" 1 "$(occurs 'P-3.1: evidence broken not written')"
is "...there is no line saying it was written" 0 "$(occurs 'P-3.1: evidence broken')"
is "...the other two runs are announced" "1 1" "$(occurs 'P-3.1: evidence normal') $(occurs 'P-3.1: evidence witness')"
is "...the runner carries on to its outcome" "P-3.1: holds 0" "$(last_line) $RC"
is "...and the broken run's output is in place" 0 "$(cmp -s $FX/captured/broken-violated.out $EV/P-3.1.broken.out; print $?)"

kase evidence P-5.6 "an evidence directory that cannot be made"
mkmodel c pass-normal witness-reached broken-violated
print "a file" > $T/afile
export TLC_EVIDENCE_DIR=$T/afile; run P-3.1 models/c; unset TLC_EVIDENCE_DIR
is "TLC_EVIDENCE_DIR that is a regular file: every run says not written" "normal witness broken" "$(print -r -- "$OUT" | sed -n 's/^P-3\.1: evidence \([a-z.A-Z]*\) not written$/\1/p' | tr '\n' ' ' | sed 's/ $//')"
is "...and the runs still decide: holds, exit 0" "P-3.1: holds 0" "$(last_line) $RC"
is "...the file is untouched" "a file" "$(<$T/afile)"

kase evidence - "an evidence file that already exists stops the pin"
mkmodel c pass-normal witness-reached broken-violated
rm -rf $EV; mkdir -p $EV; print old > $EV/P-3.1.normal.out
export TLC_EVIDENCE_DIR=$EV; run P-3.1 models/c; unset TLC_EVIDENCE_DIR
is "an existing P-3.1.normal.out: not checked" "P-3.1: NOT CHECKED (evidence file P-3.1.normal.out already exists)" "$(last_line)"
is "...exit 2, TLC never ran, the file is as it was" "2 0 old" "$RC $(calls) $(<$EV/P-3.1.normal.out)"
rm -rf $EV; mkdir -p $EV; print 7 > $EV/P-3.1.normal.rc
export TLC_EVIDENCE_DIR=$EV; run P-3.1 models/c; unset TLC_EVIDENCE_DIR
is "an existing P-3.1.normal.rc: not checked" "P-3.1: NOT CHECKED (evidence file P-3.1.normal.rc already exists)" "$(last_line)"
is "...TLC never ran, the file is as it was" "0 7" "$(calls) $(<$EV/P-3.1.normal.rc)"
rm -rf $EV; mkdir -p $EV; ln -s $T/nowhere $EV/P-3.1.normal.out
export TLC_EVIDENCE_DIR=$EV; run P-3.1 models/c; unset TLC_EVIDENCE_DIR
is "a dangling symlink in the output's place: not checked, and its target is not created" "P-3.1: NOT CHECKED (evidence file P-3.1.normal.out already exists) no" "$(last_line) $([[ -e $T/nowhere ]] && print yes || print no)"
rm -rf $EV; mkdir -p $EV; print old > $EV/P-3.1.witness.out
export TLC_EVIDENCE_DIR=$EV; run P-3.1 models/c; unset TLC_EVIDENCE_DIR
is "an existing witness file: not checked after the normal run" "P-3.1: NOT CHECKED (evidence file P-3.1.witness.out already exists)" "$(last_line)"
is "...one TLC run, the normal run's files kept, the old file as it was" "1 P-3.1.normal.out P-3.1.normal.rc P-3.1.witness.out old" "$(calls) $(evlist) $(<$EV/P-3.1.witness.out)"
rm -rf $EV; export TLC_EVIDENCE_DIR=$EV; run P-3.1 models/c; before=$(snapshot $EV); run P-3.1 models/c; unset TLC_EVIDENCE_DIR
is "a second recording into the same directory is refused, and the first one's files are unchanged" "P-3.1: NOT CHECKED (evidence file P-3.1.normal.out already exists) $before" "$(last_line) $(snapshot $EV)"

kase evidence - "an evidence directory inside the model directory"
mkmodel c pass-normal witness-reached broken-violated
ln -s $T/models/c $T/modellink
for ev in $T/models/c/ev $T/models/c $T/models/c/../c/ev $T/modellink/ev $T/models/c/ev/deeper; do
  export TLC_EVIDENCE_DIR=$ev; run P-3.1 models/c; unset TLC_EVIDENCE_DIR
  is "TLC_EVIDENCE_DIR=${ev#$T/}: not checked before any TLC run" "P-3.1: NOT CHECKED (TLC_EVIDENCE_DIR is inside the model directory) 0 2" "$(last_line) $(calls) $RC"
  is "...nothing was created in the model directory" "no" "$([[ -e $T/models/c/ev ]] && print yes || print no)"
done
mkdir -p $T/models/c-sibling
export TLC_EVIDENCE_DIR=$T/models/c-sibling/ev; run P-3.1 models/c; unset TLC_EVIDENCE_DIR
is "a directory that only shares the model directory's name as a prefix is fine: holds" "P-3.1: holds" "$(last_line)"

kase evidence - "noclobber stays inside the redirect of the TLC output"
mkmodel s pass-normal witness-reached broken-violated
print mine > $T/models/s/tlc.out; print "INVARIANT Mine" > $T/models/s/Witness.cfg; print "not a module" > $T/models/s/TlcWitnessCheck.tla
evdir; run P-3.1 models/s; unset TLC_EVIDENCE_DIR
is "regular files named like the runner's own temp files, with TLC_EVIDENCE_DIR set: holds (noclobber never reaches those writes)" "P-3.1: holds" "$(last_line)"
check "...the witness run used the generated config" "INVARIANT NotWitness" "$(<$T/fake.log.witness.cfg)"
rm -rf $EV
fi

if sel safety; then
print "== 14. safety: a Normal.cfg with a PROPERTY is refused =="
prop() { # prop <label> <the lines to append to Normal.cfg>: model c with that Normal.cfg
  kase safety P-11.1 "$1"
  mkmodel c pass-normal witness-reached broken-violated
  cp $FX/checkout/Normal.cfg $T/models/c/Normal.cfg; print -r -- "$2" >> $T/models/c/Normal.cfg
  run P-3.1 models/c
}
SAFE="P-3.1: NOT CHECKED (Normal.cfg names a temporal PROPERTY: the guard checks safety invariants only)"
prop "PROPERTY Live" "PROPERTY Live"
is "a Normal.cfg with PROPERTY Live: not checked" "$SAFE" "$(last_line)"
is "...exit 2, no TLC run, no checker prepared" "2 0 0" "$RC $(calls) $(print -r -- "$OUT" | grep -c 'tlc-check: checker')"
prop "PROPERTIES Live" "PROPERTIES Live"
is "a Normal.cfg with PROPERTIES Live: not checked" "$SAFE" "$(last_line)"
is "...exit 2, no TLC run" "2 0" "$RC $(calls)"
prop "PROPERTIES over two lines, a comment after the keyword" $'PROPERTIES (* the liveness part *)\n  Live'
is "PROPERTIES with the name on the next line: not checked" "$SAFE" "$(last_line)"
prop "a PROPERTY in a line comment" $'\\* PROPERTY Live'
is "a PROPERTY inside a \\* comment is no PROPERTY: holds" "P-3.1: holds" "$(last_line)"
prop "a PROPERTY in a block comment" $'(* PROPERTY Live *)'
is "a PROPERTY inside a (* *) comment is no PROPERTY: holds" "P-3.1: holds" "$(last_line)"
kase safety P-11.1 "a PROPERTY only in Broken.cfg"
mkmodel c pass-normal witness-reached broken-violated
cp $FX/checkout/Broken.cfg $T/models/c/Broken.cfg; print "PROPERTY Live" >> $T/models/c/Broken.cfg
run P-3.1 models/c
is "a PROPERTY that only Broken.cfg names is a difference outside the constants: not checked" "P-3.1: NOT CHECKED (broken config: Broken.cfg differs from Normal.cfg outside its CONSTANTS (PROPERTY Live))" "$(last_line)"
fi

if sel identity; then
print "== 15. identity: the checker is named before the first pin line; capture.sh; ac13-tlc.sh =="
kase identity P-4.2 "a holds run with the fake checker"
mkmodel c pass-normal witness-reached broken-violated; run P-3.1 models/c
is "TLC_CMD: holds" "P-3.1: holds" "$(last_line)"
ident custom "none pinned no tla2tools unknown" custom
is "...the warning goes to stderr, alone" "tlc-check: warning: TLC_CMD replaces TLC; its results are never credited" "$ERR"
lacks "...and not to stdout" "warning" "$OUT"

kase identity P-4.2 "two pins print the checker once"
mkmodel b pass-normal witness-reached broken-violated; run P-3.1 models/c P-3.10 models/b
is "two pins: both hold" "2 0" "$(count_outcomes) $RC"
ident custom "none pinned no tla2tools unknown" custom
is "...the warning is printed once" 1 "$(print -r -- "$ERR" | grep -c 'TLC_CMD replaces TLC')"

kase identity P-4.2 "a run that is not decided still names the checker first"
mkmodel c pass-normal witness-unreached broken-violated; run P-3.1 models/c
check "a witness never reached: not checked" "P-3.1: NOT CHECKED (witness never reached" "$(last_line)"
ident custom "none pinned no tla2tools unknown" custom

kase identity P-4.2 "a local-mode run with fake java"
mkmodel c pass-normal witness-reached broken-violated
lrun
is "a local java 21: holds" "P-3.1: holds" "$(last_line)"
check "...the header line is kept" "tlc-check: TLC 2.19 (tla2tools 1.7.4) with local java" "$OUT"
ident local "$FAKE_SHA pinned no tla2tools unknown" 'openjdk version "21.0.1" 2026-01-01'
lacks "...and says nothing of TLC_CMD" "TLC_CMD" "$OUT"
lrun FAKE_JAVA_VERSION=11.0.2
ident local "$FAKE_SHA pinned no tla2tools unknown" 'openjdk version "11.0.2" 2026-01-01'

kase identity P-4.2 "a container-mode run with fake docker"
lrun FAKE_JAVA_VERSION=1.8.0_292
is "java 1.8 is too old: the container is used and holds" "P-3.1: holds" "$(last_line)"
check "...the header line is kept" "tlc-check: TLC 2.19 (tla2tools 1.7.4) in container eclipse-temurin:21.0.13_9-jre-noble" "$OUT"
ident container "$FAKE_SHA pinned no tla2tools unknown" "image eclipse-temurin:21.0.13_9-jre-noble id sha256:feedface"
lrun TLC_FORCE_CONTAINER=1 TLC_IMAGE=example/jre:1
ident container "$FAKE_SHA pinned no tla2tools unknown" "image example/jre:1 id sha256:feedface"

kase identity P-4.2 "no checker could be prepared"
lrun FAKE_JAVA_RC=1 FAKE_DOCKER_RC=1
is "no usable java and no docker: the model line, then not checked" "P-3.1: model in models/c, rule: AtMostOneCharge|P-3.1: NOT CHECKED (no local java (11 or newer) and no docker to run one in)" "$(print -r -- "$OUT" | tr '\n' '|' | sed 's/|$//')"
lacks "...and no checker line, since no checker was prepared" "tlc-check: checker" "$OUT"
lrun TLC_FORCE_CONTAINER=1 FAKE_IMAGE_RC=1 FAKE_PULL_RC=1
is "an image that cannot be pulled: the model line, then not checked" "P-3.1: model in models/c, rule: AtMostOneCharge|P-3.1: NOT CHECKED (cannot pull the container image eclipse-temurin:21.0.13_9-jre-noble)" "$(print -r -- "$OUT" | tr '\n' '|' | sed 's/|$//')"

kase identity P-3.5 "capture.sh refuses a jar that is not the pinned one"
before=$(snapshot $FX/captured)
OUT=$(cd $T && env -u CAPTURE_DRY_RUN TLA2TOOLS_JAR=$T/fake.jar sh $FX/capture.sh only second_rule 2>&1); RC=$?
is "capture.sh only second_rule with a jar of another sha256: exit 2" 2 $RC
check "...saying it is not the pinned jar" "not the pinned $PINNED_SHA" "$OUT"
is "...no file under captured/ changed" "$before" "$(snapshot $FX/captured)"
OUT=$(cd $T && env -u CAPTURE_DRY_RUN TLA2TOOLS_JAR=$T/fake.jar sh $FX/capture.sh only no_such_variant 2>&1); RC=$?
is "...an unknown variant: exit 2, still nothing written" "2 $before" "$RC $(snapshot $FX/captured)"

kase identity P-3.6 "capture.sh dry run lists each fixture's mode and arguments and starts nothing"
before=$(snapshot $FX/captured)
OUT=$(cd $T && env -u TLA2TOOLS_JAR CAPTURE_DRY_RUN=1 XDG_CACHE_HOME=$T/no-cache HOME=$T/no-home sh $FX/capture.sh 2>&1); RC=$?
is "CAPTURE_DRY_RUN=1 sh capture.sh with no jar anywhere: exit 0" 0 $RC
is "...one line per recorded fixture (15)" 15 "$(print -r -- "$OUT" | grep -c '^[a-z0-9-]* \(through-runner\|direct\) -')"
for f in broken-clean broken-other-rule broken-cfg-error; do
  is "...$f is recorded direct with the runner's Broken-run arguments" 1 "$(occurs "$f direct -workers 1 -metadir states -config Broken.cfg Rules")"
done
is "...no other variant is direct" 3 "$(print -r -- "$OUT" | grep -c ' direct ')"
is "...every other line says through-runner" 12 "$(print -r -- "$OUT" | grep -c ' through-runner ')"
is "...the second rule's fixture runs its own config" 1 "$(occurs "broken-second-rule-violated through-runner -workers 1 -metadir states -config Broken.NoRetryWithoutTimeout.cfg Rules")"
bad=0; for f in $(print -r -- "$OUT" | awk '{ print $1 }'); do [[ -f $FX/captured/$f.out && -f $FX/captured/$f.rc ]] || bad=$((bad+1)); done
is "...every fixture it names is a captured file" 0 $bad
is "...no file under captured/ changed" "$before" "$(snapshot $FX/captured)"

kase identity P-13.2 "ac13-tlc.sh fails when the dispatcher runs no tlc-check shard"
OUT=$(cd $TD/../../../.. && AC13_SKIP_SHARD=1 AC13_RT_ONLY=nosuch RT_LOGS=$T/rtlogs zsh $TD/ac13-tlc.sh 2>&1); RC=$?
is "AC13_RT_ONLY=nosuch: exit 1" 1 $RC
is "...the last line says why" "ac13-tlc: no tlc-check ok row with a positive pass count" "$(last_line)"
matches "...after the dispatcher's own output" '^run-all: [0-9]+ shards' "${OUT%%$'\n'*}"
lacks "...and never says ok" "ac13-tlc: ok" "$OUT"
rm -rf $T/rtlogs
fi

if sel pinned-jar; then
print "== 16. the pinned jar (set TLC_REAL_JAR; not part of --only all) =="
if [[ -f $REAL_JAR && "$(shasum -a 256 $REAL_JAR | awk '{print $1}')" == $PINNED_SHA ]]; then
  kase pinned-jar P-4.2 "a download of the pinned jar, a cached one, and an explicit TLA2TOOLS_JAR"
  mkmodel c pass-normal witness-reached broken-violated
  rm -rf $T/cache; mkdir -p $T/cache
  lrun TLA2TOOLS_JAR= FAKE_CURL_BODY=$REAL_JAR
  is "no jar in the cache and a download of the pinned jar: holds" "P-3.1: holds" "$(last_line)"
  ident local "$PINNED_SHA pinned yes tla2tools 1.7.4" 'openjdk version "21.0.1" 2026-01-01'
  is "...it is now cached under the version-named path" "$PINNED_SHA" "$(shasum -a 256 $T/cache/tlc/tla2tools-1.7.4.jar | awk '{print $1}')"
  lrun TLA2TOOLS_JAR=
  is "a verified cached jar: holds" "P-3.1: holds" "$(last_line)"
  lacks "...without downloading" "curl" "$CALLS"
  check "...and java is given the cached path" "-cp ${T:A}/cache/tlc/tla2tools-1.7.4.jar tlc2.TLC" "$CALLS"
  lrun TLA2TOOLS_JAR=$REAL_JAR
  ident local "$PINNED_SHA pinned yes tla2tools 1.7.4" 'openjdk version "21.0.1" 2026-01-01'
else
  skips=$((skips+1)); print "SKIP: the pinned jar is not at $REAL_JAR (set TLC_REAL_JAR); the download-and-verify success path is not exercised"
fi
fi

#### FOOTER
short=0
if [[ -n $ONLY ]]; then
  ncases=${CASES[$ONLY]:-0}
  print "$ONLY: $ncases cases run"
  (( ncases >= ${DECLARED[$ONLY]} )) || { short=1; print "test-tlc-check: $ONLY declares ${DECLARED[$ONLY]} cases and ran $ncases"; }
  (( skips == 0 )) || { short=1; print "test-tlc-check: a case printed SKIP"; }
fi
print "\n$pass passed, $fail failed"
[[ $fail -eq 0 && $short -eq 0 ]]
