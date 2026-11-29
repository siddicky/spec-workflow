#!/bin/sh
# Re-records captured/*.out and captured/*.rc: real TLC 2.19 (tla2tools 1.7.4) output for variants of checkout/, taken
# through the real runner (skills/spec-guard/scripts/tlc-check.sh) so the arguments and the redirection are exactly
# the ones the runner uses. Needs java 11+ and the pinned jar ($TLA2TOOLS_JAR or the runner's cache path).
# Each fixture is the output of one TLC run (<name>.out) and its exit code (<name>.rc). Which variant and which of the
# runner's runs produced it is listed in captured/README.md. Re-running rewrites the files: only the times, pids,
# seeds and fingerprint numbers inside them change.
#   sh capture.sh                  every variant (rewrites every captured file; the protected ones too)
#   sh capture.sh only <variant>   only that variant's fixtures, e.g. `only second_rule`: it first checks that the jar's
#                                  sha256 is the pinned one (else exit 2, nothing written), never touches another fixture and
#                                  prints one receipt line per fixture it wrote:
#                                  capture: <variant> jar <sha256> out <sha256 of the .out> rc <rc>
#   CAPTURE_DRY_RUN=1 sh capture.sh [only <variant>]   prints "<fixture> <through-runner|direct> <argv>" per fixture and starts
#                                  nothing (no jar needed, no file written)
# A fixture is recorded through the runner (so the arguments are the runner's own), except broken-clean, broken-other-rule and
# broken-cfg-error: the runner refuses those broken configs before TLC, so they are recorded "direct", with the runner's own
# Broken-run argument vector, by record-tlc.sh in a copy of the variant model.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
RUNNER=$HERE/../../../../skills/spec-guard/scripts/tlc-check.sh
MODEL=$HERE/checkout
OUT=$HERE/captured
PINNED_SHA=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
DRY=${CAPTURE_DRY_RUN:-}
MODE=all; ONLY=""
case ${1:-} in
  "") ;;
  only) MODE=only; ONLY=${2:-}; [ $# -eq 2 ] && [ -n "$ONLY" ] || { echo "usage: capture.sh [only <variant>]" >&2; exit 2; } ;;
  *) echo "usage: capture.sh [only <variant>]" >&2; exit 2 ;;
esac
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{ print $1 }'; else shasum -a 256 "$1" | awk '{ print $1 }'; fi
}
JAR=${TLA2TOOLS_JAR:-${XDG_CACHE_HOME:-$HOME/.cache}/tlc/tla2tools-1.7.4.jar}
JAR_SHA=""
if [ -z "$DRY" ]; then
  [ -f "$JAR" ] || { echo "capture: no jar at $JAR" >&2; exit 2; }
  JAR_SHA=$(sha256_of "$JAR")
  if [ "$MODE" = only ] && [ "$JAR_SHA" != "$PINNED_SHA" ]; then
    echo "capture: the jar at $JAR has sha256 $JAR_SHA, not the pinned $PINNED_SHA; nothing written" >&2; exit 2
  fi
  export TLA2TOOLS_JAR=$JAR
  mkdir -p "$OUT"
  ROOT=$(mktemp -d "${TMPDIR:-/tmp}/tlc-capture.XXXXXX")
  trap 'rm -rf "$ROOT"' EXIT
fi
MATCHED=0

# in <file> <awk program>: rewrite a file in the variant
edit() { awk "$2" "$1" > "$1.new" && mv "$1.new" "$1"; }

v_example() { :; }
# the rule fails in the normal configuration: the two configs trade places, so Broken.cfg is still one constant (UseKey) away
v_normal_is_broken() { cp Normal.cfg Swap.cfg; cp Broken.cfg Normal.cfg; mv Swap.cfg Broken.cfg; }
# the witness cannot happen: both configs lower MaxAttempts, so Broken.cfg still differs from Normal.cfg in UseKey alone
v_no_retries() {
  edit Normal.cfg '{ sub(/MaxAttempts = 2/, "MaxAttempts = 1"); print }'
  edit Broken.cfg '{ sub(/MaxAttempts = 2/, "MaxAttempts = 1"); print }'
}
v_broken_is_normal() { cp Normal.cfg Broken.cfg; }                         # the guard is switched off in name only
v_broken_deadlocks() { edit Checkout.tla '{ print } /^Finished ==/ { getline; print; print "  /\\ UseKey" }'; }
v_syntax_error() { edit Checkout.tla '/^  \/\\ client = "idle"/ { print "  /\\ client = "; next } { print }'; }
v_broken_cfg_error() { edit Broken.cfg '{ sub(/UseKey = FALSE/, "UseKey = ") ; print }'; }
v_broken_other_rule() {
  edit Rules.tla '{ print } /^AtMostOneCharge ==/ { print "AttemptsBounded == attempts < 1" }'
  edit Broken.cfg '{ sub(/INVARIANT AtMostOneCharge/, "INVARIANT AttemptsBounded"); print }'
}
v_init_false() { edit Checkout.tla '{ print } /^  \/\\ attempts = 0$/ { print "  /\\ FALSE" }'; }
v_no_finished() { edit Checkout.tla '/^  \\\/ Finished$/ { next } { print }'; }
v_rule_false_at_init() { edit Rules.tla '{ sub(/charges <= 1/, "charges >= 1"); print }'; }
# a second rule with its own guard constant: the client may send again while still waiting unless UseTimeout. Normal.cfg and
# Broken.cfg keep UseTimeout = TRUE; Broken.NoRetryWithoutTimeout.cfg switches only that guard off (UseKey stays TRUE)
v_second_rule() {
  edit Checkout.tla '/^  UseKey,/ { print; print "  UseTimeout,    \\* TRUE: the client sends again only after it has timed out"; next }
    /^  \/\\ client \\in \{"idle", "timedout"\}$/ { print "  /\\ \\/ client \\in {\"idle\", \"timedout\"}"; print "     \\/ (~UseTimeout /\\ client = \"waiting\")"; next }
    { print }'
  edit Rules.tla '{ print } /^Witness ==/ { print ""; print "\\* A retry follows a timeout."; print "NoRetryWithoutTimeout == attempts >= 2 => timedOut" }'
  printf '%s\n' 'SPECIFICATION Spec' 'CONSTANTS' '  UseKey = TRUE' '  UseTimeout = TRUE' '  MaxAttempts = 2' 'INVARIANTS' '  AtMostOneCharge' '  NoRetryWithoutTimeout' > Normal.cfg
  sed 's/UseKey = TRUE/UseKey = FALSE/' Normal.cfg > Broken.cfg
  sed 's/UseTimeout = TRUE/UseTimeout = FALSE/' Normal.cfg > Broken.NoRetryWithoutTimeout.cfg
}

# the runner's own TLC arguments for one of its runs (Normal, Witness, Broken, Broken.<Rule>)
argv_of() {
  case $1 in
    Normal) echo "-workers 1 -metadir states -config Normal.cfg Rules" ;;
    Witness) echo "-workers 1 -metadir states -config Witness.cfg TlcWitnessCheck" ;;
    *) echo "-workers 1 -metadir states -config $1.cfg Rules" ;;
  esac
}
# receipt <fixture> <variant function>: what was written, as one line
receipt() {
  printf 'capture: %s jar %s out %s rc %s\n' "${2#v_}" "$JAR_SHA" "$(sha256_of "$OUT/$1.out")" "$(cat "$OUT/$1.rc")"
}
# selected <variant function>: whether this invocation records it
selected() {
  [ "$MODE" = all ] && return 0
  [ "v_$ONLY" = "$1" ] && { MATCHED=1; return 0; }
  return 1
}

# record <fixture> <variant function> <run: Normal|Witness|Broken|Broken.<Rule>> [extra TLC flags]
record() {
  fixture=$1 variant=$2 run=$3 extra=${4:-}
  selected "$variant" || return 0
  if [ -n "$DRY" ]; then printf '%s through-runner %s%s\n' "$fixture" "${extra:+$extra }" "$(argv_of "$run")"; return 0; fi
  d=$ROOT/$fixture; mkdir -p "$d/model" "$d/rec"
  cp -R "$MODEL"/. "$d/model"/
  ( cd "$d/model" && $variant )
  REC_DIR=$d/rec REC_EXTRA=$extra TLC_CMD=$HERE/record-tlc.sh TMPDIR=$ROOT sh "$RUNNER" P-3.1 "$d/model" > "$d/runner.txt" 2>&1 || true
  [ -f "$d/rec/$run.out" ] || { echo "capture: $fixture: the runner never reached the $run run" >&2; cat "$d/runner.txt" >&2; exit 1; }
  cp "$d/rec/$run.out" "$OUT/$fixture.out"; cp "$d/rec/$run.rc" "$OUT/$fixture.rc"
  printf '%-26s %-8s exit %-3s %s\n' "$fixture" "$run" "$(cat "$OUT/$fixture.rc")" "$(tail -1 "$d/runner.txt")"
  [ "$MODE" = only ] && receipt "$fixture" "$variant"
  return 0
}

# record_direct <fixture> <variant function>: the runner refuses these broken configs before TLC (not one constant apart from
# Normal.cfg), so record-tlc.sh runs TLC in a copy of the variant model with the runner's own Broken-run arguments
record_direct() {
  fixture=$1 variant=$2
  selected "$variant" || return 0
  if [ -n "$DRY" ]; then printf '%s direct %s\n' "$fixture" "$(argv_of Broken)"; return 0; fi
  d=$ROOT/$fixture; mkdir -p "$d/model" "$d/rec"
  cp -R "$MODEL"/. "$d/model"/
  ( cd "$d/model" && $variant )
  ( cd "$d/model" && REC_DIR=$d/rec TLA2TOOLS_JAR=$JAR sh "$HERE/record-tlc.sh" $(argv_of Broken) > "$d/runner.txt" 2>&1 ) || true
  [ -f "$d/rec/Broken.out" ] || { echo "capture: $fixture: record-tlc.sh wrote no output" >&2; cat "$d/runner.txt" >&2; exit 1; }
  cp "$d/rec/Broken.out" "$OUT/$fixture.out"; cp "$d/rec/Broken.rc" "$OUT/$fixture.rc"
  printf '%-26s %-8s exit %-3s %s\n' "$fixture" direct "$(cat "$OUT/$fixture.rc")" "$(tail -1 "$d/runner.txt")"
  [ "$MODE" = only ] && receipt "$fixture" "$variant"
  return 0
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
record_direct broken-clean v_broken_is_normal
record broken-deadlock        v_broken_deadlocks   Broken
record_direct broken-cfg-error v_broken_cfg_error
record_direct broken-other-rule v_broken_other_rule
record broken-second-rule-violated v_second_rule Broken.NoRetryWithoutTimeout

if [ "$MODE" = only ] && [ "$MATCHED" = 0 ]; then echo "capture: no variant named $ONLY" >&2; exit 2; fi
[ -z "$DRY" ] || exit 0
if grep -l "$HOME\|$(id -un)" "$OUT"/*.out >/dev/null 2>&1; then echo "capture: a fixture names the home directory or user" >&2; exit 1; fi
