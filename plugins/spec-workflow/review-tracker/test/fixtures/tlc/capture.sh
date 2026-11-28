#!/bin/sh
# Re-records captured/*.out and captured/*.rc: real TLC 2.19 (tla2tools 1.7.4) output for variants of checkout/, taken
# through the real runner (skills/spec-guard/scripts/tlc-check.sh) so the arguments and the redirection are exactly
# the ones the runner uses. Needs java 11+ and the pinned jar ($TLA2TOOLS_JAR or the runner's cache path).
# Each fixture is the output of one TLC run (<name>.out) and its exit code (<name>.rc). Which variant and which of the
# runner's three runs produced it is listed in captured/README.md. Re-running rewrites the files: only the times, pids,
# seeds and fingerprint numbers inside them change.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
RUNNER=$HERE/../../../../skills/spec-guard/scripts/tlc-check.sh
MODEL=$HERE/checkout
OUT=$HERE/captured
JAR=${TLA2TOOLS_JAR:-${XDG_CACHE_HOME:-$HOME/.cache}/tlc/tla2tools-1.7.4.jar}
[ -f "$JAR" ] || { echo "capture: no jar at $JAR" >&2; exit 2; }
export TLA2TOOLS_JAR=$JAR
mkdir -p "$OUT"
ROOT=$(mktemp -d "${TMPDIR:-/tmp}/tlc-capture.XXXXXX")
trap 'rm -rf "$ROOT"' EXIT

# in <file> <awk program>: rewrite a file in the variant
edit() { awk "$2" "$1" > "$1.new" && mv "$1.new" "$1"; }

v_example() { :; }
v_normal_is_broken() { cp Broken.cfg Normal.cfg; }                         # the rule fails in the normal configuration
v_no_retries() { edit Normal.cfg '{ sub(/MaxAttempts = 2/, "MaxAttempts = 1"); print }'; }   # the witness cannot happen
# the guard is switched off in name only: the body ignores UseKey, so Broken.cfg (one constant changed) still holds
v_broken_is_normal() { edit Checkout.tla '{ sub(/IF UseKey \/\\ charges >= 1/, "IF charges >= 1"); print }'; }
v_broken_deadlocks() { edit Checkout.tla '{ print } /^Finished ==/ { getline; print; print "  /\\ UseKey" }'; }
v_syntax_error() { edit Checkout.tla '/^  \/\\ client = "idle"/ { print "  /\\ client = "; next } { print }'; }
v_broken_cfg_error() { edit Broken.cfg '{ sub(/UseKey = FALSE/, "UseKey = ") ; print }'; }
# a second rule, AttemptsBounded; Broken.cfg changes only MaxAttempts, which breaks that rule and not AtMostOneCharge
v_broken_other_rule() {
  edit Rules.tla '{ print } /^AtMostOneCharge ==/ { print "AttemptsBounded == attempts <= 2" }'
  edit Normal.cfg '{ sub(/INVARIANT AtMostOneCharge/, "INVARIANT AtMostOneCharge AttemptsBounded"); print }'
  sed -e 's/MaxAttempts = 2/MaxAttempts = 3/' Normal.cfg > Broken.cfg
}
v_init_false() { edit Checkout.tla '{ print } /^  \/\\ attempts = 0$/ { print "  /\\ FALSE" }'; }
v_no_finished() { edit Checkout.tla '/^  \\\/ Finished$/ { next } { print }'; }
v_rule_false_at_init() { edit Rules.tla '{ sub(/charges <= 1/, "charges >= 1"); print }'; }

# record <fixture> <variant function> <run: Normal|Witness|Broken> [extra TLC flags]
record() {
  fixture=$1 variant=$2 run=$3 extra=${4:-}
  d=$ROOT/$fixture; mkdir -p "$d/model" "$d/rec"
  cp -R "$MODEL"/. "$d/model"/
  ( cd "$d/model" && $variant )
  REC_DIR=$d/rec REC_EXTRA=$extra TLC_CMD=$HERE/record-tlc.sh TMPDIR=$ROOT sh "$RUNNER" P-3.1 "$d/model" > "$d/runner.txt" 2>&1 || true
  [ -f "$d/rec/$run.out" ] || { echo "capture: $fixture: the runner never reached the $run run" >&2; cat "$d/runner.txt" >&2; exit 1; }
  cp "$d/rec/$run.out" "$OUT/$fixture.out"; cp "$d/rec/$run.rc" "$OUT/$fixture.rc"
  printf '%-26s %-8s exit %-3s %s\n' "$fixture" "$run" "$(cat "$OUT/$fixture.rc")" "$(tail -1 "$d/runner.txt")"
}

record pass-normal            v_example            Normal
record witness-reached        v_example            Witness
record broken-violated        v_example            Broken
record normal-violated        v_normal_is_broken   Normal
record continue-violations    v_normal_is_broken   Normal -continue
record initial-state-violated v_rule_false_at_init Normal
record normal-deadlock        v_no_finished        Normal
record zero-states            v_init_false         Normal
record parse-error            v_syntax_error       Normal
record witness-unreached      v_no_retries         Witness
record broken-clean           v_broken_is_normal   Broken
record broken-deadlock        v_broken_deadlocks   Broken
record broken-cfg-error       v_broken_cfg_error   Broken
record broken-other-rule      v_broken_other_rule  Broken

if grep -l "$HOME\|$(id -un)" "$OUT"/*.out >/dev/null 2>&1; then echo "capture: a fixture names the home directory or user" >&2; exit 1; fi
