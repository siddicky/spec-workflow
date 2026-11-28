#!/bin/zsh
# Contract test: skills/spec-guard/scripts/tlc-check.sh, the runner behind a property pin. No Java, no docker, no network:
# TLC_CMD points at fixtures/tlc/fake-tlc.sh (section 8 puts fake java, docker and curl on PATH instead), which replays REAL
# TLC 2.19 output captured in fixtures/tlc/captured/ (its README says which model variant produced each file).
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
#  10. negative controls (one broken config per rule), the one-constant delta between Normal.cfg and a broken config, a clean
#      run that exits non-zero, the evidence kept in TLC_EVIDENCE_DIR, the checker line
# Usage: zsh test-tlc-check.sh      (scratch under /tmp/rt-tlc-check; the shard runner rewrites that path)
set -u
TD=${RT_TD:-${0:A:h}}
RUNNER=${RT_RUNNER:-$TD/../../skills/spec-guard/scripts/tlc-check.sh}   # RT_RUNNER: a mutated copy, to see the test fail
FX=$TD/fixtures/tlc
T=/tmp/rt-tlc-check
rm -rf $T && mkdir -p $T/tmp $T/models $T/elsewhere $T/synth
export TMPDIR=$T/tmp   # the runner's temp copies land here, so anything left behind is visible
export TLC_CMD=$FX/fake-tlc.sh FAKE_FIXTURES=$FX/captured FAKE_LOG=$T/fake.log
unset TLA2TOOLS_JAR TLC_FORCE_CONTAINER TLC_IMAGE TLC_EVIDENCE_DIR
SH=${RT_SH:-sh}

pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:500}"; fi }
is() { if [[ "$3" == "$2" ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:500}"; fi }
matches() { if [[ "$3" =~ $2 ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want match: $2\n  got: ${3:0:500}"; fi }
lacks() { if [[ "$3" != *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  must not contain: $2\n  got: ${3:0:500}"; fi }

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

# one pin through three fixtures: the outcome line is the only one, and the last; the exit code; how many TLC runs happened;
# the path printed right before a VIOLATED or deadlock outcome; the output fits the executor's window; no -continue
expect() { # expect <label> <normal> <witness> <broken> <exit> <TLC runs> <outcome regex> [path]
  local label=$1 want_rc=$5 want_calls=$6 re=$7 wantpath=${8:-}
  mkmodel c $2 $3 $4
  run P-3.1 models/c
  is "$label: exit $want_rc" $want_rc $RC
  is "$label: exactly one outcome line" 1 "$(count_outcomes)"
  matches "$label: the outcome is the last line" "$re" "$(last_line)"
  is "$label: TLC runs made" $want_calls "$(calls)"
  [[ -n $wantpath ]] && matches "$label: the counterexample path comes last before the outcome" '^State [0-9]+: ' "$(line_before_last)"
  (( $(nlines) <= 60 && ${#OUT} <= 4000 )) && { pass=$((pass+1)); print "PASS: $label: output fits 60 lines and 4000 characters"; } || { fail=$((fail+1)); print "FAIL: $label: output is $(nlines) lines, ${#OUT} characters"; }
  lacks "$label: -continue is never passed" "-continue" "$(<$T/fake.log)"
}

print "== 1. every captured outcome, one pin =="
#      label                                   normal                witness           broken            exit runs outcome
expect "pass"                                  pass-normal           witness-reached   broken-violated   0 3 '^P-3\.1: holds$'
expect "rule violated in the normal config"    normal-violated       witness-reached   broken-violated   1 1 '^P-3\.1: VIOLATED$' path
expect "rule violated by the initial state"    initial-state-violated witness-reached  broken-violated   1 1 '^P-3\.1: VIOLATED$' path
expect "witness never reached"                 pass-normal           witness-unreached broken-violated   2 2 '^P-3\.1: NOT CHECKED \(witness never reached: .*\)$'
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
expect "a -continue run (exit 0, violations, 'No error has been found') is not holds" continue-violations witness-reached broken-violated 1 1 '^P-3\.1: VIOLATED$' path
check "the -continue fixture really is that shape" "No error has been found" "$(<$FX/captured/continue-violations.out)"
is "...and exits 0" 0 "$(<$FX/captured/continue-violations.rc)"
check "...and holds nowhere in the output" "VIOLATED" "$OUT"
lacks "...no line says holds" ": holds" "$OUT"
is "...only the first counterexample is printed" 1 "$(print -r -- "$OUT" | grep -c '^State 1: ')"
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
is "run 1 sees the model directory's files and nothing else (TLC's output is kept outside the copy)" "Broken.cfg Checkout.tla Normal.cfg Rules.tla replay.map" "$(print -r -- "$LOG" | sed -n 1p | sed 's/.* files=//')"
is "run 2 sees them plus the generated Witness.cfg and wrapper module" "Broken.cfg Checkout.tla Normal.cfg Rules.tla TlcWitnessCheck.tla Witness.cfg replay.map" "$(print -r -- "$LOG" | sed -n 2p | sed 's/.* files=//')"
is "run 3 sees the model directory's files again, none left from run 2" "Broken.cfg Checkout.tla Normal.cfg Rules.tla replay.map" "$(print -r -- "$LOG" | sed -n 3p | sed 's/.* files=//')"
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
is "the script directory is unchanged after the runs" "" "$(cd $T/self && ls -A | grep -v '^\(Broken.cfg\|Checkout.tla\|Normal.cfg\|Rules.tla\|replay.map\|tlc-check.sh\)$')"
printf '%s\n' "Normal.cfg normal-violated" "Witness.cfg witness-reached" "Broken.cfg broken-violated" > $T/self/replay.map
OUT=$(cd $T/elsewhere && $SH $T/self/tlc-check.sh P-3.1 2>&1); RC=$?
is "...and VIOLATED there: exit 1" 1 $RC
is "...with the outcome last" "P-3.1: VIOLATED" "$(last_line)"

print "== 5. shapes of Normal.cfg =="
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
(* the rules *)
INVARIANTS
  AtMostOneCharge   \* the promise
  AttemptsBounded
CHECK_DEADLOCK TRUE
EOF
sed 's/UseKey = TRUE/UseKey = FALSE/' $T/models/m/Normal.cfg > $T/models/m/Broken.cfg
cp $T/models/m/Broken.cfg $T/models/m/Broken.AttemptsBounded.cfg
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
printf '%s\n' 'SPECIFICATION Spec' 'CONSTANTS UseKey = TRUE MaxAttempts = 2' 'INVARIANT AtMostOneCharge AttemptsBounded \* both' > $T/models/m/Normal.cfg
sed 's/UseKey = TRUE/UseKey = FALSE/' $T/models/m/Normal.cfg > $T/models/m/Broken.cfg
cp $T/models/m/Broken.cfg $T/models/m/Broken.AttemptsBounded.cfg
run P-3.1 models/m
is "both rules on one INVARIANT line, a negative control for each: holds" "P-3.1: holds" "$(last_line)"
is "...the witness config keeps one INVARIANT line" 1 "$(grep -c 'INVARIANT' $T/fake.log.witness.cfg)"
printf '%s\n' 'SPECIFICATION Spec' 'CONSTANTS UseKey = TRUE MaxAttempts = 2' '\* INVARIANT AtMostOneCharge' > $T/models/m/Normal.cfg
run P-3.1 models/m
is "an INVARIANT inside a comment is no rule: not checked" "P-3.1: NOT CHECKED (Normal.cfg names no INVARIANT)" "$(last_line)"
is "...exit 2" 2 $RC
is "...TLC never ran" 0 "$(calls)"
# a Broken.cfg that violates a name Normal.cfg does not list
mkmodel m pass-normal witness-reached broken-other-rule
run P-3.1 models/m
is "Broken violates AttemptsBounded, Normal names only AtMostOneCharge: not checked" 2 $RC

print "== 6. usage errors, a shell error ends with 2 =="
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
matches "a TLC_CMD that cannot run is not checked" '^P-3\.1: NOT CHECKED \(normal config: TLC did not complete' "$(last_line)"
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
  image) exit "${FAKE_IMAGE_RC:-0}" ;;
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
lrun
is "a local java 21: holds" "P-3.1: holds" "$(last_line)"
check "...the header says local java" "with local java" "$OUT"
is "...the checker line names the jar's sha256 and the mode (the fake jar is not the pinned one: no version tag)" 1 "$(print -r -- "$OUT" | grep -cFx "tlc-check: checker jar sha256 $FAKE_SHA mode local")"
lacks "...and says nothing of TLC_CMD" "TLC_CMD" "$OUT"
check "...TLC is started as java -XX:+UseParallelGC -cp <jar> tlc2.TLC -workers 1 -metadir states -config ..." "java -XX:+UseParallelGC -cp ${T:A}/fake.jar tlc2.TLC -workers 1 -metadir states -config Normal.cfg Rules" "$CALLS"
lacks "...docker is not used" "docker run" "$CALLS"
lrun FAKE_JAVA_VERSION=1.8.0_292
is "java 1.8 is too old for tla2tools 1.7.4: the container is used" "P-3.1: holds" "$(last_line)"
check "...docker run was called" "docker run" "$CALLS"
check "...the header says container" "in container eclipse-temurin:21.0.13_9-jre-noble" "$OUT"
is "...and the checker line says container, with the image" 1 "$(print -r -- "$OUT" | grep -cFx "tlc-check: checker jar sha256 $FAKE_SHA mode container eclipse-temurin:21.0.13_9-jre-noble")"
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
if [[ -f $REAL_JAR && "$(shasum -a 256 $REAL_JAR | awk '{print $1}')" == $PINNED_SHA ]]; then
  rm -rf $T/cache; mkdir -p $T/cache
  lrun TLA2TOOLS_JAR= FAKE_CURL_BODY=$REAL_JAR
  is "no jar in the cache and a download of the pinned jar: holds" "P-3.1: holds" "$(last_line)"
  is "...the checker line carries the sha256 and the tla2tools version tag" 1 "$(print -r -- "$OUT" | grep -cFx "tlc-check: checker jar sha256 $PINNED_SHA (tla2tools 1.7.4) mode local")"
  is "...it is now cached under the version-named path" "$PINNED_SHA" "$(shasum -a 256 $T/cache/tlc/tla2tools-1.7.4.jar | awk '{print $1}')"
  lrun TLA2TOOLS_JAR=
  is "a verified cached jar: holds" "P-3.1: holds" "$(last_line)"
  lacks "...without downloading" "curl" "$CALLS"
  check "...and java is given the cached path" "-cp ${T:A}/cache/tlc/tla2tools-1.7.4.jar tlc2.TLC" "$CALLS"
else
  print "SKIP: the pinned jar is not at $REAL_JAR (set TLC_REAL_JAR); the download-and-verify success path is not exercised"
fi

print "== 9. a symlink in the model directory cannot redirect a write =="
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

print "== 10. negative controls, config deltas, exit codes, evidence =="
# The two-rule model: Normal.cfg checks AtMostOneCharge and AttemptsBounded. cfg2 <UseKey> <MaxAttempts> prints such a config;
# a broken config is Normal.cfg (cfg2 TRUE 2) with one constant changed. Only the files in the model directory are edited,
# after mkmodel; Broken.cfg is mapped to the third fixture, other configs by a line appended to replay.map.
cfg2() { printf '%s\n' 'SPECIFICATION Spec' 'CONSTANTS' "  UseKey = $1" "  MaxAttempts = $2" 'INVARIANTS' '  AtMostOneCharge' '  AttemptsBounded'; }
mk2() { # mk2 <normal> <witness> <Broken.cfg fixture>: model c with the two-rule Normal.cfg and a Broken.cfg that switches UseKey off
  mkmodel c $1 $2 $3
  cfg2 TRUE 2 > $T/models/c/Normal.cfg; cfg2 FALSE 2 > $T/models/c/Broken.cfg
}
negctl() { # negctl <rule> <config> <fixture> <UseKey> <MaxAttempts>: a Broken.<rule>.cfg in model c, mapped to a fixture
  cfg2 $4 $5 > $T/models/c/$2; print "$2 $3" >> $T/models/c/replay.map
}
occurs() { print -r -- "$OUT" | grep -cFx "$1"; }   # how often an output line appears

# -- a second rule needs a broken config of its own
mk2 pass-normal witness-reached broken-violated
run P-3.1 models/c
is "two rules, Broken.cfg violates AtMostOneCharge, no Broken.AttemptsBounded.cfg: exit 2" 2 $RC
is "...not checked, naming the rule and the file to add" "P-3.1: NOT CHECKED (no broken config violates AttemptsBounded: add Broken.AttemptsBounded.cfg (Normal.cfg with the guard of AttemptsBounded switched off))" "$(last_line)"
is "...TLC ran 3 times (normal, witness, Broken.cfg)" 3 "$(calls)"
is "...exactly one outcome line" 1 "$(count_outcomes)"
lacks "...and no line says holds" ": holds" "$OUT"
mk2 pass-normal witness-reached broken-violated; negctl AttemptsBounded Broken.AttemptsBounded.cfg broken-violated FALSE 2
run P-3.1 models/c
is "Broken.AttemptsBounded.cfg reports AtMostOneCharge: exit 2" 2 $RC
is "...not checked, naming both rules" "P-3.1: NOT CHECKED (Broken.AttemptsBounded.cfg violates AtMostOneCharge, not AttemptsBounded)" "$(last_line)"
matches "...its counterexample path comes last before the outcome" '^State [0-9]+: ' "$(line_before_last)"
is "...TLC ran 4 times" 4 "$(calls)"
is "...exactly one outcome line" 1 "$(count_outcomes)"
mk2 pass-normal witness-reached broken-violated; negctl AttemptsBounded Broken.AttemptsBounded.cfg broken-clean FALSE 2
run P-3.1 models/c
is "Broken.AttemptsBounded.cfg that passes clean: exit 2" 2 $RC
matches "...not checked: it does not violate AttemptsBounded" '^P-3\.1: NOT CHECKED \(Broken\.AttemptsBounded\.cfg does not violate AttemptsBounded \(30 distinct states, no error\)\)$' "$(last_line)"
mk2 pass-normal witness-reached broken-violated; negctl AttemptsBounded Broken.AttemptsBounded.cfg broken-deadlock FALSE 2
run P-3.1 models/c
is "Broken.AttemptsBounded.cfg that deadlocks: exit 2" 2 $RC
check "...not checked: a deadlock is no violation of AttemptsBounded" "NOT CHECKED (Broken.AttemptsBounded.cfg: deadlock reached, no rule violation)" "$(last_line)"
mk2 pass-normal witness-reached broken-violated; negctl AttemptsBounded Broken.AttemptsBounded.cfg broken-other-rule TRUE 2
run P-3.1 models/c
is "Broken.AttemptsBounded.cfg that is Normal.cfg: exit 2" 2 $RC
check "...not checked: it switches no guard off" "is the same as Normal.cfg" "$(last_line)"
check "...and names the file" "Broken.AttemptsBounded.cfg" "$(last_line)"
is "...TLC ran 3 times: the broken config of the second rule never ran" 3 "$(calls)"
mk2 pass-normal witness-reached broken-violated; negctl AttemptsBounded Broken.AttemptsBounded.cfg broken-other-rule FALSE 3
run P-3.1 models/c
check "Broken.AttemptsBounded.cfg that changes UseKey and MaxAttempts: not checked, 2 constants" "changes 2 constants" "$(last_line)"
check "...and names the file" "Broken.AttemptsBounded.cfg" "$(last_line)"

# -- both rules have a broken config of their own
mk2 pass-normal witness-reached broken-violated; negctl AttemptsBounded Broken.AttemptsBounded.cfg broken-other-rule TRUE 3
run P-3.1 models/c
is "two rules, a negative control for each: holds" "P-3.1: holds" "$(last_line)"
is "...exit 0" 0 $RC
is "...TLC ran 4 times" 4 "$(calls)"
is "...the run for the second rule is on its own config" 1 "$(print -r -- "$(<$T/fake.log)" | sed -n 4p | grep -c 'args=-workers 1 -metadir states -config Broken.AttemptsBounded.cfg Rules ')"
is "...the first negative control is reported, with its config and the constant that differs" 1 "$(occurs 'P-3.1: negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)')"
is "...and the second" 1 "$(occurs 'P-3.1: negative control: AttemptsBounded <- Broken.AttemptsBounded.cfg (constant MaxAttempts)')"
is "...two negative control lines in all" 2 "$(print -r -- "$OUT" | grep -c 'negative control:')"
is "...exactly one outcome line" 1 "$(count_outcomes)"
# the other way round: Broken.cfg violates the second rule, the first one gets the file
mk2 pass-normal witness-reached broken-other-rule; negctl AtMostOneCharge Broken.AtMostOneCharge.cfg broken-violated FALSE 2
run P-3.1 models/c
is "Broken.cfg violates AttemptsBounded, Broken.AtMostOneCharge.cfg violates AtMostOneCharge: holds" "P-3.1: holds" "$(last_line)"
is "...credit to AttemptsBounded from Broken.cfg" 1 "$(occurs 'P-3.1: negative control: AttemptsBounded <- Broken.cfg (constant UseKey)')"
is "...credit to AtMostOneCharge from its own file" 1 "$(occurs 'P-3.1: negative control: AtMostOneCharge <- Broken.AtMostOneCharge.cfg (constant UseKey)')"
is "...TLC ran 4 times" 4 "$(calls)"
mk2 pass-normal witness-reached broken-other-rule
run P-3.1 models/c
is "...and without Broken.AtMostOneCharge.cfg it names the first rule" "P-3.1: NOT CHECKED (no broken config violates AtMostOneCharge: add Broken.AtMostOneCharge.cfg (Normal.cfg with the guard of AtMostOneCharge switched off))" "$(last_line)"
# a rule Broken.cfg already credits needs no file, and a Broken.<rule>.cfg for it is never run
mk2 pass-normal witness-reached broken-violated; negctl AttemptsBounded Broken.AttemptsBounded.cfg broken-other-rule FALSE 2; negctl AtMostOneCharge Broken.AtMostOneCharge.cfg broken-clean FALSE 2
run P-3.1 models/c
is "an extra Broken.AtMostOneCharge.cfg for a rule Broken.cfg already violates: holds" "P-3.1: holds" "$(last_line)"
is "...and it is not run (4 TLC runs)" 4 "$(calls)"
# one rule only: Broken.cfg is the only negative control, no further run
mkmodel c pass-normal witness-reached broken-violated
run P-3.1 models/c
is "one rule: 3 TLC runs and one negative control line" "3 1" "$(calls) $(print -r -- "$OUT" | grep -c 'negative control:')"
check "...it names Broken.cfg and the constant that differs" "P-3.1: negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)" "$OUT"

# -- a broken config differs from Normal.cfg in exactly one CONSTANT value and in nothing else
bad_delta() { # bad_delta <label> <Broken.cfg text> <reason after "broken config: "> [TLC runs, 2 by default]
  mkmodel c pass-normal witness-reached broken-violated
  print -r -- "$2" > $T/models/c/Broken.cfg
  run P-3.1 models/c
  is "$1: not checked, saying why" "P-3.1: NOT CHECKED (broken config: $3)" "$(last_line)"
  is "...exit 2" 2 $RC
  is "...the normal and the witness run only (TLC never ran on Broken.cfg)" "${4:-2} 0" "$(calls) $(grep -c -- '-config Broken.cfg' $T/fake.log)"
  is "...one outcome line" 1 "$(count_outcomes)"
}
NORMAL_CFG=$(<$FX/checkout/Normal.cfg)
bad_delta "a Broken.cfg identical to Normal.cfg" "$NORMAL_CFG" "Broken.cfg is the same as Normal.cfg: it switches no guard off"
bad_delta "...the same with other comments and layout" $'\\* nothing changed\nSPECIFICATION   Spec\n(* the bounds *) CONSTANTS UseKey = TRUE\n    MaxAttempts = 2\n\nINVARIANT AtMostOneCharge   \\* the rule' "Broken.cfg is the same as Normal.cfg: it switches no guard off"
bad_delta "a Broken.cfg that changes two constants (UseKey and MaxAttempts)" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 3\nINVARIANT AtMostOneCharge' "Broken.cfg changes 2 constants; change exactly one (the guard)"
bad_delta "a Broken.cfg that also adds a directive (CHECK_DEADLOCK FALSE)" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2\nINVARIANT AtMostOneCharge\nCHECK_DEADLOCK FALSE' "Broken.cfg differs from Normal.cfg outside its CONSTANTS (CHECK_DEADLOCK FALSE)"
bad_delta "a Broken.cfg that checks another rule instead of changing a constant" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2\nINVARIANT AttemptsBounded' "Broken.cfg differs from Normal.cfg outside its CONSTANTS (INVARIANT AttemptsBounded)"
bad_delta "a Broken.cfg without the INVARIANT line" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2' "Broken.cfg differs from Normal.cfg outside its CONSTANTS (a directive is missing)"
bad_delta "a Broken.cfg that drops a constant" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\nINVARIANT AtMostOneCharge' "Broken.cfg drops the constant MaxAttempts"
bad_delta "a Broken.cfg that adds a constant" $'SPECIFICATION Spec\nCONSTANTS\n  UseKey = FALSE\n  MaxAttempts = 2\n  Extra = 1\nINVARIANT AtMostOneCharge' "Broken.cfg adds the constant Extra"
# the same one-constant change in another layout, with comments, is accepted
mkmodel c pass-normal witness-reached broken-violated
cat > $T/models/c/Broken.cfg <<'EOF'
\* Normal.cfg with the guard switched off
SPECIFICATION   Spec
(* all the bounds on one line *)
CONSTANTS UseKey = FALSE MaxAttempts = 2   \* the guard is off

INVARIANT AtMostOneCharge   \* the rule
EOF
run P-3.1 models/c
is "a Broken.cfg with comments, other layout and the one constant changed: holds" "P-3.1: holds" "$(last_line)"
is "...exit 0 and 3 TLC runs" "0 3" "$RC $(calls)"
check "...the constant is named" "P-3.1: negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)" "$OUT"
mkmodel c pass-normal witness-reached broken-violated
printf '%s\n' 'SPECIFICATION Spec' 'CONSTANT MaxAttempts=2' 'CONSTANT UseKey=FALSE' 'INVARIANT' '  AtMostOneCharge' > $T/models/c/Broken.cfg
run P-3.1 models/c
is "...constants in another order, one per CONSTANT line, no spaces around =: holds" "P-3.1: holds" "$(last_line)"
# the check comes right before the broken run: a model violated in its normal run is VIOLATED even when Broken.cfg equals Normal.cfg
mkmodel c normal-violated witness-reached broken-violated
cp $FX/checkout/Broken.cfg $T/models/c/Normal.cfg
cmp -s $T/models/c/Normal.cfg $T/models/c/Broken.cfg
is "(Normal.cfg and Broken.cfg are the same file here)" 0 $?
run P-3.1 models/c
is "Normal.cfg = Broken.cfg and the normal run violates the rule: VIOLATED" "P-3.1: VIOLATED" "$(last_line)"
is "...exit 1" 1 $RC
is "...one TLC run, no complaint about the broken config" "1 0" "$(calls) $(print -r -- "$OUT" | grep -c 'same as Normal.cfg')"
matches "...with the counterexample path before the outcome" '^State [0-9]+: ' "$(line_before_last)"

# -- "No error has been found" counts only when TLC exited 0
synth() { cp $FX/captured/$2.out $T/synth/$1.out; print $3 > $T/synth/$1.rc; }   # synth <name> <captured fixture> <exit code>: the same output, another exit code
synth pass-rc1 pass-normal 1
synth pass-rc143 pass-normal 143
synth witness-clean-rc1 witness-unreached 1
synth broken-clean-rc1 broken-clean 1
expect "a clean normal run that exits 1" $T/synth/pass-rc1 witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC reported no error but exited 1\)$'
expect "a clean normal run that exits 143 (killed)" $T/synth/pass-rc143 witness-reached broken-violated 2 1 '^P-3\.1: NOT CHECKED \(normal config: TLC reported no error but exited 143\)$'
expect "a clean witness run that exits 1" pass-normal $T/synth/witness-clean-rc1 broken-violated 2 2 '^P-3\.1: NOT CHECKED \(witness never reached: TLC reported no error but exited 1\)$'
expect "a clean broken run that exits 1" pass-normal witness-reached $T/synth/broken-clean-rc1 2 3 '^P-3\.1: NOT CHECKED \(broken config: TLC reported no error but exited 1\)$'
check "the same output with exit 0 is a clean run (the synthetic fixtures differ only in the exit code)" "No error has been found" "$(<$T/synth/pass-rc1.out)"
is "...the real fixture exits 0" 0 "$(<$FX/captured/pass-normal.rc)"

# -- TLC_EVIDENCE_DIR: every TLC run's complete output and exit code
EV=$T/evidence
mkmodel c pass-normal witness-reached broken-violated
before=$(cd $T/models/c && find . | LC_ALL=C sort | xargs cksum 2>&1)
rm -rf $EV; export TLC_EVIDENCE_DIR=$EV
run P-3.1 models/c
unset TLC_EVIDENCE_DIR
is "TLC_EVIDENCE_DIR on a passing run: holds" "P-3.1: holds" "$(last_line)"
is "...it holds exactly the three runs' output and exit code files" "P-3.1.broken.out P-3.1.broken.rc P-3.1.normal.out P-3.1.normal.rc P-3.1.witness.out P-3.1.witness.rc" "$(ls $EV | LC_ALL=C sort | tr '\n' ' ' | sed 's/ $//')"
cmp -s $FX/captured/pass-normal.out $EV/P-3.1.normal.out; is "...normal.out is the captured pass-normal.out, byte for byte" 0 $?
cmp -s $FX/captured/witness-reached.out $EV/P-3.1.witness.out; is "...witness.out is witness-reached.out" 0 $?
cmp -s $FX/captured/broken-violated.out $EV/P-3.1.broken.out; is "...broken.out is broken-violated.out" 0 $?
is "...the exit codes are 0, 12, 12" "0 12 12" "$(<$EV/P-3.1.normal.rc) $(<$EV/P-3.1.witness.rc) $(<$EV/P-3.1.broken.rc)"
is "...the model directory is unchanged" "$before" "$(cd $T/models/c && find . | LC_ALL=C sort | xargs cksum 2>&1)"
is "...nothing is left in TMPDIR" "" "$(ls -A $T/tmp)"
rm -rf $EV; run P-3.1 models/c
is "no TLC_EVIDENCE_DIR: nothing is kept" "no" "$([[ -e $EV ]] && print yes || print no)"
# two rules: the second negative control is kept under its own name
mk2 pass-normal witness-reached broken-violated; negctl AttemptsBounded Broken.AttemptsBounded.cfg broken-other-rule FALSE 2
rm -rf $EV; export TLC_EVIDENCE_DIR=$EV
run P-3.1 models/c
unset TLC_EVIDENCE_DIR
is "two rules with evidence: holds" "P-3.1: holds" "$(last_line)"
is "...four runs, four pairs of files" "P-3.1.broken.AttemptsBounded.out P-3.1.broken.AttemptsBounded.rc P-3.1.broken.out P-3.1.broken.rc P-3.1.normal.out P-3.1.normal.rc P-3.1.witness.out P-3.1.witness.rc" "$(ls $EV | LC_ALL=C sort | tr '\n' ' ' | sed 's/ $//')"
cmp -s $FX/captured/broken-other-rule.out $EV/P-3.1.broken.AttemptsBounded.out; is "...broken.AttemptsBounded.out is broken-other-rule.out" 0 $?
is "...with its exit code" "12" "$(<$EV/P-3.1.broken.AttemptsBounded.rc)"
cmp -s $FX/captured/broken-violated.out $EV/P-3.1.broken.out; is "...and broken.out is still Broken.cfg's" 0 $?
# a run that stops early keeps what ran; the exit code is the one TLC gave; two pins share the directory
mkmodel v normal-violated witness-reached broken-violated
mkmodel a $T/synth/pass-rc1 witness-reached broken-violated
mkmodel b pass-normal witness-reached broken-violated
rm -rf $EV; export TLC_EVIDENCE_DIR=$EV
run P-3.1 models/v P-3.2 models/a P-3.10 models/b
unset TLC_EVIDENCE_DIR
is "three pins in one directory: exit 1 (one VIOLATED)" 1 $RC
is "...the violated pin kept its one run, the exit-1 pin one run, the passing pin three" "P-3.1.normal.out P-3.1.normal.rc P-3.10.broken.out P-3.10.broken.rc P-3.10.normal.out P-3.10.normal.rc P-3.10.witness.out P-3.10.witness.rc P-3.2.normal.out P-3.2.normal.rc" "$(ls $EV | LC_ALL=C sort | tr '\n' ' ' | sed 's/ $//')"
is "...the clean run that exited 1 is kept with that exit code" "1" "$(<$EV/P-3.2.normal.rc)"
cmp -s $FX/captured/pass-normal.out $EV/P-3.2.normal.out; is "...and with its complete output" 0 $?
is "...the violated run is kept with TLC's exit code 12" "12" "$(<$EV/P-3.1.normal.rc)"
rm -rf $EV

# -- the checker line under TLC_CMD
mkmodel c pass-normal witness-reached broken-violated
run P-3.1 models/c
is "TLC_CMD: the checker line says custom, once" 1 "$(occurs 'tlc-check: checker custom (TLC_CMD) mode custom')"
lacks "...and there is no jar sha256 line" "jar sha256" "$OUT"
mkmodel b pass-normal witness-reached broken-violated
run P-3.1 models/c P-3.10 models/b
is "two pins: the checker line is still printed once" 1 "$(occurs 'tlc-check: checker custom (TLC_CMD) mode custom')"

print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
