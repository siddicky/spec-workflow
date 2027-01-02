#!/bin/sh
# tlc-check.sh: decide a "property pin" (a rule stated as a TLA+ model) with TLC, and print one outcome line per pin.
#
# Usage:
#   tlc-check.sh P-3.1                         check the model in this script's own directory
#   tlc-check.sh P-3.1 <dir> [P-3.2 <dir> ...] check each pin's model in its directory (relative to the current directory)
#
# A model directory holds:
#   Rules.tla    module Rules, EXTENDS the model body. Defines the rule invariant(s) and `Witness`, a state predicate
#                that is TRUE in the state the witness describes (e.g. a timeout, then a retry, then the late response).
#   Normal.cfg   the bounds. Its INVARIANT(S) names are the rules. Also SPECIFICATION (or INIT/NEXT) and CONSTANTS.
#   Broken.cfg   Normal.cfg with the guard switched off and nothing else changed: the same directives, exactly one CONSTANT
#                value different. The runner compares the two (after comments) and refuses any other difference.
#   Broken.<R>.cfg  one per rule R when Normal.cfg names more than one rule: then each rule needs its own file, beside
#                Broken.cfg (TLC stops at the first violation, so one broken config credits one rule). Same one-constant rule
#                as Broken.cfg.
#   <body>.tla   the model body (the actions), whatever Rules EXTENDS.
# The directory may hold regular files only: a symlink (or fifo, socket) anywhere in it makes the pin NOT CHECKED, because
# the runner writes its own files next to the copy of the model and a link could aim one of those writes elsewhere.
# Normal.cfg and Broken.cfg: one directive per line.
# A CONSTANTS value that is a "double-quoted string" is one token, internal whitespace included ("a b" and "a  b" differ); a
# string that never closes makes the pin NOT CHECKED ("<cfg>: cannot read its CONSTANTS"). A Normal.cfg with a PROPERTY or
# PROPERTIES directive is NOT CHECKED: the guard checks safety invariants only.
#
# A narrowed or stopped search is never a pass. The pin is NOT CHECKED, and the reason names the construct, when:
#   - Normal.cfg uses a directive other than SPECIFICATION, INIT, NEXT, INVARIANT(S), CONSTANT(S) and CHECK_DEADLOCK TRUE
#     (so CONSTRAINT(S), ACTION_CONSTRAINT(S), VIEW, SYMMETRY, ALIAS, TYPE, TYPE_CONSTRAINT, CHECK_DEADLOCK FALSE and any
#     directive not listed here).
#     A broken config has the directives of Normal.cfg, so it needs no rule of its own.
#   - a .tla file under the model directory uses the word ASSUME, ASSUMPTION, AXIOM or TLCSet outside comments and strings.
#   - the normal run finished without an error but TLC left states on its queue, or did not report how many it left. A run
#     that TLC stopped at a violation or a deadlock leaves states there by design and is not affected.
# The first two are decided from the files, before any TLC run.
#
# The runner reads a .cfg or .tla file as TLC does or refuses it, also before any TLC run. The pin is NOT CHECKED when:
#   - Normal.cfg, a broken config the pin uses or a .tla file under the model directory holds an ASCII control character
#     other than tab, line feed and carriage return.
#   - the path of a .tla file under the model directory holds a line break.
#
# Per pin up to three steps, each TLC run in its own private temp copy of the directory (nothing is written to the repo):
#   1. normal   Rules + Normal.cfg. Holds only if TLC completed with no error and explored at least one state.
#               A violated rule -> VIOLATED, with the counterexample path. Then the witness run of step 2 is made, under a
#               time limit, to tell whether the scenario is reached in the failing model; it never changes the outcome, and
#               no broken config is run.
#   2. witness  Normal.cfg with its INVARIANT directives dropped and `NotWitness == ~Witness` as the only invariant. Reached
#               only if TLC reports NotWitness violated. Otherwise the model proves nothing (it may have no retries at all).
#   3. broken   Rules + Broken.cfg. Must violate a rule named in Normal.cfg. Deadlock, parse error, another invariant or a
#               clean pass do not count. Then, for each rule Broken.cfg did not violate, Rules + Broken.<rule>.cfg, which
#               must violate that rule. Every rule needs its own negative control, or the pin is NOT CHECKED.
# The runner reads TLC's "Error: Invariant <name> is violated." lines and decides a run only when TLC finished (a "Finished in"
# line) and its exit code agrees with what it printed: violated needs exit 12, deadlock 11, clean 0 (with "No error has been
# found" and at least one distinct state). A run TLC could not start (126, 127), one a signal ended (above 128, except TLC's own
# 150 to 153 and 255 setup errors, which keep their diagnostic), an unfinished one, or any other pairing is NOT CHECKED with
# the reason. With -continue TLC prints its violations, then "No error has been found", and exits 0: never a pass. It never
# passes -continue.
#
# After a violation the order is: "<pin>: scenario after the violation: reached", "... : not reached (<why>)" (only a clean,
# finished search that never meets the witness) or "... : not established (<why>)"; "<pin>: normal config: rule <R> is
# violated; counterexample path:"; the path of the normal run; "<pin>: VIOLATED".
#
# Output: detail lines, then per pin the counterexample path (one line per state, changed variables only) printed last
# before the outcome, then exactly one outcome line, anchored and alone on its line:
#   P-3.1: holds
#   P-3.1: VIOLATED
#   P-3.1: NOT CHECKED (<reason>)
# Exit: 0 only when every pin holds; 1 when any pin is VIOLATED; 2 otherwise (not checked, or a usage error).
#
# TLC is tla2tools 1.7.4 (TLC 2.19), -workers 1.
#   Java   a local `java` (11 or newer) when `java -version` works, else a version-pinned JRE container through docker.
#   Jar    $TLA2TOOLS_JAR, else ${XDG_CACHE_HOME:-$HOME/.cache}/tlc/tla2tools-1.7.4.jar (downloaded, sha256-verified).
# Environment:
#   TLA2TOOLS_JAR         use this jar as given
#   TLC_FORCE_CONTAINER=1 use docker even when a local java works
#   TLC_IMAGE             container image (default below)
#   TLC_SCENARIO_LIMIT_SEC  seconds the witness run after a violation may take: a whole number above 0, default 300 (any other
#                         value means 300). Then, and when the runner is interrupted, the run's whole process group is killed, so
#                         a wrapper leaves no checker behind (setsid, or the shell's job control where there is none). In a
#                         container the checker runs under `timeout -s KILL` in the image. No other run has a limit.
#   TLC_CMD               test hook: replaces the whole TLC invocation; run as `$TLC_CMD <tlc args>` with the current
#                         directory set to the run's temp copy. No java, jar or docker is needed then.
#   TMPDIR                where the temp copies go (removed on exit)
#   TLC_EVIDENCE_DIR      when set, every TLC run writes its combined output straight to <pin>.<run>.out there (opened
#                         with noclobber in a subshell around that one redirect, so a run killed mid-way leaves its partial
#                         output) and the runner writes the exit code to <pin>.<run>.rc once TLC returns (run: normal,
#                         witness, broken, broken.<rule>). A file of either name that exists makes the pin NOT CHECKED (for
#                         the witness run after a violation: the scenario is not established, and the pin stays VIOLATED). It
#                         must not be inside the model directory (the recording script puts it beside the guards file).
# Detail lines the recording script reads, printed before the first "<pin>:" line, once: "tlc-check: checker mode
# <custom|local|container>", "tlc-check: checker jar sha256 <hex|none> pinned <yes|no> tla2tools <1.7.4|unknown>",
# "tlc-check: checker runtime <first line of java -version | image <name> id <id> | custom>"; per pin "<pin>: witness
# reached ...", "<pin>: negative control: <rule> <- <config> (constant <name>)" and "<pin>: evidence <run>" (or
# "<pin>: evidence <run> not written" when either evidence file could not be written; the run goes on). With TLC_CMD set,
# stderr also gets "tlc-check: warning: TLC_CMD replaces TLC; its results are never credited".
set -u

TLA_VERSION=1.7.4
TLA_URL=https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar
TLA_SHA256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
TLC_IMAGE=${TLC_IMAGE:-eclipse-temurin:21.0.13_9-jre-noble}
MAX_PATH_STATES=20    # a longer path keeps its first 3 states and its last ones
MAX_PATH_LINE=160     # characters per path line

VIOL=0
NOTC=0
RUNNER_READY=""       # "", "ok" or "failed" (java/docker/jar are resolved once, on the first pin that needs them)
RUNNER_WHY=""
MODE=""               # custom | local | container
EVDIR=""              # TLC_EVIDENCE_DIR as an absolute path, once check_pin has accepted it
JAR=""
RUN_N=0
RUN_LIMIT=""          # seconds the next TLC run may take; empty: no limit
CHECKER_PID=""        # a TLC run in the background, which has a limit; it leads its own process group
OWN_GROUP=""          # "setsid" when that is what starts the group

usage() {
  echo "usage: tlc-check.sh P-3.1                          (model in this script's directory)" >&2
  echo "       tlc-check.sh P-3.1 <dir> [P-3.2 <dir> ...]  (one model directory per pin)" >&2
  exit 2
}

SELF=$(cd "$(dirname "$0")" && pwd) || exit 2
if [ $# -eq 0 ]; then usage; fi
if [ $# -gt 1 ] && [ $(($# % 2)) -ne 0 ]; then usage; fi
n=1
for a in "$@"; do
  if [ $((n % 2)) -eq 1 ] && ! printf '%s\n' "$a" | grep -Eq '^P-[0-9]+\.[0-9]+$'; then
    echo "tlc-check: not a pin id: $a" >&2
    usage
  fi
  n=$((n + 1))
done

TMP=$(mktemp -d "${TMPDIR:-/tmp}/tlc-check.XXXXXX") || { echo "tlc-check: cannot create a temp directory" >&2; exit 2; }
TMP=$(cd "$TMP" && pwd -P)
# Exit 1 means VIOLATED and nothing else: a shell error or a signal on the way ends the run with 2.
FINISHED=""
# the pid as well as its group, for a run that is not yet in a group of its own
kill_checker() {
  kill -s KILL -- "-$CHECKER_PID" 2>/dev/null
  kill -s KILL "$CHECKER_PID" 2>/dev/null
}
cleanup() {
  trap '' HUP INT TERM
  if [ -n "$CHECKER_PID" ]; then kill_checker; wait "$CHECKER_PID" 2>/dev/null; fi
  rm -rf "$TMP"; [ -n "$FINISHED" ] || exit 2
}
trap cleanup EXIT
trap 'exit 2' HUP INT TERM
mkdir "$TMP/out" || { echo "tlc-check: cannot create a temp directory" >&2; exit 2; }

say() { printf '%s\n' "$*"; }

# one line, at most 200 characters
oneline() {
  printf '%s' "$1" | tr '\r\n\t' '   ' | awk '{ gsub(/  +/, " "); sub(/^ /, ""); sub(/ $/, ""); if (length($0) > 200) $0 = substr($0, 1, 197) "..."; print }'
}

not_checked() { # not_checked <pin> <reason>
  NOTC=$((NOTC + 1))
  say "$1: NOT CHECKED ($(oneline "$2"))"
}
violated() { VIOL=$((VIOL + 1)); say "$1: VIOLATED"; }
holds() { say "$1: holds"; }

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{ print $1 }'
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{ print $1 }'
  else openssl dgst -sha256 "$1" | awk '{ print $NF }'
  fi
}

java_usable() { # a local java of version 11 or newer
  command -v java >/dev/null 2>&1 || return 1
  v=$(java -version 2>&1) || return 1
  m=$(printf '%s\n' "$v" | awk -F'"' '/version "/ { split($2, p, "."); m = p[1]; if (m == 1) m = p[2]; print m + 0; exit }')
  [ -n "$m" ] && [ "$m" -ge 11 ]
}

resolve_jar() { # sets JAR, or RUNNER_WHY
  if [ -n "${TLA2TOOLS_JAR:-}" ]; then
    if [ ! -f "$TLA2TOOLS_JAR" ]; then RUNNER_WHY="TLA2TOOLS_JAR is not a file: $TLA2TOOLS_JAR"; return 1; fi
    JAR=$(cd "$(dirname "$TLA2TOOLS_JAR")" && pwd -P)/$(basename "$TLA2TOOLS_JAR")
    return 0
  fi
  JAR=${XDG_CACHE_HOME:-${HOME:-/tmp}/.cache}/tlc/tla2tools-$TLA_VERSION.jar
  if [ -f "$JAR" ]; then
    if [ "$(sha256_of "$JAR")" != "$TLA_SHA256" ]; then
      RUNNER_WHY="$JAR does not match sha256 $TLA_SHA256; delete it to download the pinned jar again"
      return 1
    fi
  else
    mkdir -p "$(dirname "$JAR")" || { RUNNER_WHY="cannot create $(dirname "$JAR")"; return 1; }
    part="$JAR.part.$$"
    if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 2 -o "$part" "$TLA_URL" >/dev/null 2>&1
    elif command -v wget >/dev/null 2>&1; then wget -q -O "$part" "$TLA_URL" >/dev/null 2>&1
    else RUNNER_WHY="no tla2tools jar at $JAR and neither curl nor wget to download it"; return 1
    fi
    if [ ! -s "$part" ]; then rm -f "$part"; RUNNER_WHY="could not download tla2tools $TLA_VERSION from $TLA_URL"; return 1; fi
    if [ "$(sha256_of "$part")" != "$TLA_SHA256" ]; then rm -f "$part"; RUNNER_WHY="the downloaded tla2tools jar does not match sha256 $TLA_SHA256"; return 1; fi
    mv -f "$part" "$JAR" || { rm -f "$part"; RUNNER_WHY="cannot write $JAR"; return 1; }
  fi
  JAR=$(cd "$(dirname "$JAR")" && pwd -P)/$(basename "$JAR")
}

prepare_runner() { # decides how TLC runs; once
  [ -n "$RUNNER_READY" ] && { [ "$RUNNER_READY" = ok ]; return; }
  RUNNER_READY=failed
  if [ -n "${TLC_CMD:-}" ]; then
    MODE=custom
    say "tlc-check: TLC through TLC_CMD"
    say "tlc-check: checker mode custom"
    say "tlc-check: checker jar sha256 none pinned no tla2tools unknown"
    say "tlc-check: checker runtime custom"
    echo "tlc-check: warning: TLC_CMD replaces TLC; its results are never credited" >&2
    RUNNER_READY=ok; return 0
  fi
  if [ "${TLC_FORCE_CONTAINER:-}" != 1 ] && java_usable; then
    MODE=local
  elif command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    MODE=container
  elif [ "${TLC_FORCE_CONTAINER:-}" = 1 ]; then
    RUNNER_WHY="TLC_FORCE_CONTAINER=1 but docker is not available"; return 1
  else
    RUNNER_WHY="no local java (11 or newer) and no docker to run one in"; return 1
  fi
  resolve_jar || return 1
  if [ "$MODE" = container ]; then
    if ! docker image inspect "$TLC_IMAGE" >/dev/null 2>&1 && ! docker pull -q "$TLC_IMAGE" >/dev/null 2>&1; then
      RUNNER_WHY="cannot pull the container image $TLC_IMAGE"; return 1
    fi
    say "tlc-check: TLC 2.19 (tla2tools $TLA_VERSION) in container $TLC_IMAGE"
    imgid=$(docker image inspect --format '{{.Id}}' "$TLC_IMAGE" 2>/dev/null | sed -n 1p)
    runtime="image $TLC_IMAGE id ${imgid:-unknown}"
  else
    say "tlc-check: TLC 2.19 (tla2tools $TLA_VERSION) with local java"
    runtime=$(java -version 2>&1 | sed -n 1p)
  fi
  jsha=$(sha256_of "$JAR")
  if [ "$jsha" = "$TLA_SHA256" ]; then jpin="pinned yes tla2tools $TLA_VERSION"; else jpin="pinned no tla2tools unknown"; fi
  say "tlc-check: checker mode $MODE"
  say "tlc-check: checker jar sha256 $jsha $jpin"
  say "tlc-check: checker runtime $runtime"
  RUNNER_READY=ok
  return 0
}

# tlc_exec <workdir> <module> <config>: replaces the calling subshell with TLC, the workdir as its current directory and
# metadir; its output is the caller's
tlc_exec() {
  wd=$1 mod=$2 cfg=$3
  case $MODE in
    custom) cd "$wd" && exec $OWN_GROUP $TLC_CMD -workers 1 -metadir states -config "$cfg" "$mod" ;;
    local) cd "$wd" && exec $OWN_GROUP java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -workers 1 -metadir states -config "$cfg" "$mod" ;;
    container)
      set -- java -XX:+UseParallelGC -cp /opt/tla2tools.jar tlc2.TLC -workers 1 -metadir states -config "$cfg" "$mod"
      [ -z "$RUN_LIMIT" ] || set -- timeout -s KILL "$RUN_LIMIT" "$@"
      exec docker run --rm --network none --user "$(id -u):$(id -g)" -v "$wd:/work" -v "$JAR:/opt/tla2tools.jar:ro" -w /work \
        "$TLC_IMAGE" "$@" ;;
  esac
}

# tlc_into <workdir> <module> <config> <outfile> [noclobber]: to be called in a subshell
tlc_into() {
  [ -z "${5:-}" ] || set -C
  exec >"$4" 2>&1
  tlc_exec "$1" "$2" "$3"
}

# end_within: waits for the checker started in the background, kills its group after RUN_LIMIT seconds or once it has ended,
# returns its exit code
end_within() {
  waited=0
  while kill -0 "$CHECKER_PID" 2>/dev/null; do
    if [ "$waited" = "$RUN_LIMIT" ]; then kill_checker; break; fi
    sleep 1; waited=$((waited + 1))
  done
  wait "$CHECKER_PID" 2>/dev/null; ended=$?
  kill -s KILL -- "-$CHECKER_PID" 2>/dev/null
  CHECKER_PID=""
  return "$ended"
}

# run_tlc <workdir> <module> <config> <outfile> [noclobber]: sets TLC_RC. With noclobber the output file is opened in a subshell
# that has `set -C` and nothing else does: the run fails to start rather than overwrite a file, and the runner's other
# temp writes are never affected. A container ends its own run at the limit.
run_tlc() {
  if [ -n "$RUN_LIMIT" ] && [ "$MODE" != container ]; then
    # dash has no job control without a terminal, and macOS has no setsid
    if command -v setsid >/dev/null 2>&1; then OWN_GROUP=setsid; else set -m; fi
    ( tlc_into "$@" ) </dev/null 2>/dev/null &
    CHECKER_PID=$!
    set +m
    end_within
    TLC_RC=$?
    OWN_GROUP=""
  else
    ( tlc_into "$@" ) </dev/null 2>/dev/null
    TLC_RC=$?
  fi
}

# phys_path <path>: the absolute physical path, for a path that need not exist yet (its nearest existing ancestor is resolved)
phys_path() {
  pp=$1
  while [ "${pp%/}" != "$pp" ] && [ "$pp" != / ]; do pp=${pp%/}; done
  case $pp in /*) ;; *) pp=$PWD/$pp ;; esac
  rest=""
  while [ ! -d "$pp" ]; do
    rest=/${pp##*/}$rest; pp=${pp%/*}
    [ -n "$pp" ] || pp=/
  done
  ( cd "$pp" 2>/dev/null && printf '%s%s\n' "$(pwd -P)" "$rest" )
}

# tlc_run <pin> <run> <workdir> <module> <config>: one TLC run, sets TLC_RC and OUTF (the file the output is in). With
# $TLC_EVIDENCE_DIR (EVDIR) the combined output is written straight to <pin>.<run>.out there, so a run killed mid-way leaves
# its partial output, and the exit code to <pin>.<run>.rc once TLC returns. Prints "<pin>: evidence <run>" when both files are
# written, "<pin>: evidence <run> not written" when either is not (the run goes on in the temp dir). Returns 1, without a run,
# with TAKEN saying so, when a file of either name already exists.
tlc_run() {
  tpin=$1 trun=$2
  if [ -z "$EVDIR" ]; then run_tlc "$3" "$4" "$5" "$OUTF"; return 0; fi
  evo=$EVDIR/$tpin.$trun.out evr=$EVDIR/$tpin.$trun.rc
  for evf in "$evo" "$evr"; do
    if [ -e "$evf" ] || [ -L "$evf" ]; then TAKEN="evidence file ${evf##*/} already exists"; return 1; fi
  done
  if [ ! -d "$EVDIR" ] || [ ! -w "$EVDIR" ]; then
    run_tlc "$3" "$4" "$5" "$OUTF"
    say "$tpin: evidence $trun not written"; return 0
  fi
  run_tlc "$3" "$4" "$5" "$evo" noclobber
  if [ -f "$evo" ] && [ ! -L "$evo" ]; then
    OUTF=$evo
    if ( set -C; printf '%s\n' "$TLC_RC" > "$evr" ) 2>/dev/null; then say "$tpin: evidence $trun"; else say "$tpin: evidence $trun not written"; fi
  else
    # the output file could not be opened, so TLC never started: run it now with the temp output; the evidence is missing,
    # TLC's output still decides the pin
    run_tlc "$3" "$4" "$5" "$OUTF"
    say "$tpin: evidence $trun not written"
  fi
  return 0
}

# private_copy <model dir>: sets W to a new temp directory holding a copy of it, and OUTF to where TLC's output goes. The
# output is kept outside the copy, and check_pin has already refused a model directory with symlinks, so nothing the model
# directory holds can redirect a write the runner makes (its output file, Witness.cfg, TlcWitnessCheck.tla).
private_copy() {
  RUN_N=$((RUN_N + 1))
  W=$TMP/run$RUN_N
  OUTF=$TMP/out/run$RUN_N.out
  mkdir -p "$W" && cp -R "$1"/. "$W"/ && rm -rf "$W/states"
}

# first_irregular <dir>: prints the first path under <dir> that is neither a regular file nor a directory (a symlink, a fifo...)
first_irregular() {
  ( cd "$1" && find . ! -type f ! -type d -print 2>/dev/null | LC_ALL=C sort | sed -n '1s#^\./##p' )
}

# control_character_refusal <dir> <file>: "<file> holds a control character ..." when <dir>/<file> has an ASCII control character
# other than tab, line feed and carriage return, or nothing. TLC tells such bytes apart in a string, and some awks do not.
control_character_refusal() {
  [ "$(($(LC_ALL=C tr -d '\011\012\015\040-\176\200-\377' < "$1/$2" | wc -c)))" -eq 0 ] ||
    printf '%s holds a control character other than tab, line feed and carriage return\n' "$2"
}

# tlc_text <file>: the file with one line per line TLC reads: it ends a line at a carriage return as well as at a newline
tlc_text() {
  LC_ALL=C awk '{ sub(/\r$/, ""); gsub(/\r/, "\n"); print }' < "$1"
}

# cfg_tool <names|strip|norm|temporal> <cfg>: names -> the INVARIANT names, one per line; strip -> the cfg without its comments
# and its INVARIANT directives, wherever on a line they stand (a line that held nothing else is dropped);
# temporal -> "PROPERTY" when the cfg has a PROPERTY or PROPERTIES directive;
# lint -> nothing when every line of its CONSTANT(S) section is blank, a full-line \* comment or one plain "Name = value" binding
# (the CONSTANTS header may carry that binding), else "line <n> (<the line>): <what>" and exit 4 (an allowlist, so any other form,
# a <- or [Module] override above all, is refused);
# norm -> the cfg without comments, one line per directive ("D <keyword> <tokens>") and one per constant ("C <name> <op value>").
# Tokens end where TLC ends them, so punctuation needs no space around it. A "double-quoted string" is one token with its
# internal whitespace kept, so two values are equal only when their token lists are byte-identical. norm exits 3
# when a CONSTANTS value cannot be tokenized (an unterminated string).
cfg_tool() {
  tlc_text "$2" | LC_ALL=C awk -v mode="$1" '
    # the position of the first double quote, (* or \* in s (0: none)
    function first_special(s,   q, a, b, m) {
      q = index(s, "\""); a = index(s, "(*"); b = index(s, "\\*"); m = 0
      if (q > 0) m = q
      if (a > 0 && (m == 0 || a < m)) m = a
      if (b > 0 && (m == 0 || b < m)) m = b
      return m
    }
    # the end of the string literal that opens at s[q] (0 when it is never closed)
    function string_end(s, q,   j, n, ch) {
      n = length(s)
      for (j = q + 1; j <= n; j++) { ch = substr(s, j, 1); if (ch == "\\") { j++; continue } if (ch == "\"") return j }
      return 0
    }
    # tok[1..nt] = the tokens of s. A "double-quoted string", a word, a run of comparison characters and a run of characters
    # outside ASCII are one token each; = and <- stand alone, and so does any other character. TLC reads WF_x and SF_x as two
    # tokens, split after the underscore.
    function tokenize(s,   i, n, c, e, len) {
      nt = 0; lastbad = 0; n = length(s); i = 1
      while (i <= n) {
        c = substr(s, i, 1)
        if (c == " " || c == "\t" || c == "\r") { i++; continue }
        if (c == "\"") {
          e = string_end(s, i)
          if (e == 0) { lastbad = 1; tok[++nt] = substr(s, i); tpos[nt] = i; break }
          len = e - i + 1
        }
        else if (is_eq(s, i)) len = 1
        else if (is_arrow(s, i)) len = 2
        else if (index(COMPARISON, c) > 0) {
          len = 1
          while (i + len <= n && index(COMPARISON, substr(s, i + len, 1)) > 0 && !is_eq(s, i + len) && !is_arrow(s, i + len)) len++
        }
        else if (match(substr(s, i), /^[WS]F_/) || match(substr(s, i), /^[A-Za-z0-9_]+/) || match(substr(s, i), /^[^ -~\t\r]+/)) len = RLENGTH
        else len = 1
        tok[++nt] = substr(s, i, len); tpos[nt] = i; i += len
      }
    }
    function blanked(s, i,   n) { n = length(tok[i]); return substr(s, 1, tpos[i] - 1) sprintf("%" n "s", "") substr(s, tpos[i] + n) }
    function is_eq(s, j,   pv, nx) {
      if (substr(s, j, 1) != "=") return 0
      pv = substr(s, j - 1, 1); nx = substr(s, j + 1, 1)
      return (j == 1 || index(COMPARISON, pv) == 0) && nx != "=" && nx != ">"
    }
    function is_arrow(s, j) { return substr(s, j, 2) == "<-" && substr(s, j - 1, 1) != "<" }
    function nonspace(s,   t) { t = s; gsub(/[ \t\r]/, "", t); return length(t) }
    function refuse(msg,   shown) {
      if (lintmsg != "") return
      shown = $0; sub(/^[ \t]+/, "", shown); sub(/[ \t\r]+$/, "", shown)
      if (length(shown) > 40) shown = substr(shown, 1, 37) "..."
      lintmsg = "line " NR " (" shown "): " msg
    }
    # the tokens tok[s..nt] must be Name = value: one name, one "=", a value of plain tokens (no override, scope, keyword)
    function binding(s,   nm, i, t, c1) {
      nm = tok[s]
      if (nm in iskw) return refuse("an inline directive keyword (" nm ")")
      if (nm !~ /^[A-Za-z_][A-Za-z0-9_]*$/) { if (index(nm, "[") || index(nm, "]")) return refuse("a [Module] scope"); return refuse("not a plain Name = value binding") }
      if (s == nt) return refuse("not a plain Name = value binding")
      t = tok[s + 1]
      if (t == "<-") return refuse("a <- substitution")
      if (index(t, "[") || index(t, "]")) return refuse("a [Module] scope")
      if (t != "=") return refuse("not a plain Name = value binding")
      if (s + 1 == nt) return refuse("an empty value")
      for (i = s + 2; i <= nt; i++) {
        t = tok[i]; c1 = substr(t, 1, 1)
        if (c1 == "\"") continue
        if (t == "=") return refuse("two bindings on one line")
        if (t == "<-") return refuse("a <- substitution")
        if (t in iskw) return refuse("an inline directive keyword (" t ")")
        if (index(t, "[") || index(t, "]")) return refuse("a [Module] scope")
        if (t !~ /^[A-Za-z0-9_.,{}<>-]+$/) return refuse("a token the grammar does not model (" t ")")
      }
      if (!binding_ok(btext)) return refuse("a value outside the allowed forms")
      if (nm in seen) return refuse(nm " is bound twice")
      seen[nm] = 1
    }
    # the length of the scalar value at the start of s (0: none): an integer, a bare name that is not a cfg keyword and
    # that TLC reads as one token, or a "string" with no quote, backslash or brace inside. A caller checks what follows it.
    function scalar_len(s,   w) {
      if (match(s, /^"[^"\\{}]*"/)) return RLENGTH
      if (match(s, /^-?[0-9]+/)) return RLENGTH
      if (match(s, /^[A-Za-z_][A-Za-z0-9_]*/)) { w = substr(s, 1, RLENGTH); return (w in iskw || w ~ /^[WS]F_/) ? 0 : RLENGTH }
      return 0
    }
    # v is one scalar, or one flat set of scalars ({} included), and nothing else: the only text whose tokens cannot differ
    # between this reader and the TLC lexer
    function value_ok(v,   p, l, c, n) {
      n = length(v)
      if (substr(v, 1, 1) != "{") { l = scalar_len(v); return (l > 0 && l == n) }
      p = 2
      while (substr(v, p, 1) == " " || substr(v, p, 1) == "\t") p++
      if (substr(v, p, 1) == "}") return (p == n)
      while (1) {
        l = scalar_len(substr(v, p)); if (l == 0) return 0
        p += l
        while (substr(v, p, 1) == " " || substr(v, p, 1) == "\t") p++
        c = substr(v, p, 1)
        if (c == "}") return (p == n)
        if (c != ",") return 0
        p++
        while (substr(v, p, 1) == " " || substr(v, p, 1) == "\t") p++
      }
    }
    # t is the whole text of one binding line: optional spaces, Name, =, one value, optional spaces, end of line
    function binding_ok(t,   v) {
      sub(/[ \t\r]+$/, "", t)
      if (!match(t, /^[ \t]*[A-Za-z_][A-Za-z0-9_]*[ \t]*=[ \t]*/)) return 0
      v = substr(t, RLENGTH + 1)
      return value_ok(v)
    }
    function lint_line(   f, i, first, inconst) {
      if (lastbad) return                       # an unterminated string: norm reports it as unreadable
      f = 0
      for (i = 1; i <= nt; i++) if (tok[i] != "") { f = i; break }
      inconst = (sec == "CONSTANT" || sec == "CONSTANTS")
      if (f == 0) {                              # nothing but whitespace and comments
        if (inconst) {
          if (startcom) return refuse("a block comment still open")
          for (i = 1; i <= ncm; i++) if (cmk[i] == "(*") return refuse("a (* block comment")
        }
        return
      }
      first = tok[f]
      if (first in iskw) {
        sec = first
        if (first != "CONSTANT" && first != "CONSTANTS") {
          for (i = f + 1; i <= nt; i++) if (tok[i] == "CONSTANT" || tok[i] == "CONSTANTS") return refuse("an inline " tok[i] " directive")
          return
        }
        for (i = 1; i <= ncm; i++) if (cmpos[i] > 0) return refuse(cmk[i] == "(*" ? "a (* block comment" : "a trailing comment")
        btext = substr(out, index(out, first) + length(first))
        if (f < nt) binding(f + 1)
        return
      }
      if (!inconst) return
      if (startcom) return refuse("a block comment still open")
      for (i = 1; i <= ncm; i++) return refuse(cmk[i] == "(*" ? "a (* block comment" : "a trailing comment")
      btext = out
      binding(f)
    }
    BEGIN {
      n = split("INIT NEXT SPECIFICATION INVARIANT INVARIANTS PROPERTY PROPERTIES CONSTANT CONSTANTS CONSTRAINT CONSTRAINTS ACTION_CONSTRAINT ACTION_CONSTRAINTS SYMMETRY VIEW TYPE TYPE_CONSTRAINT ALIAS POSTCONDITION CHECK_DEADLOCK TERMINAL", kw, " ")
      for (i = 1; i <= n; i++) iskw[kw[i]] = 1
      COMPARISON = "<>=/\\#"
      inv = 0; incom = 0; bad = 0; sec = ""; lintmsg = ""
    }
    {
      line = $0; out = ""; startcom = incom; ncm = 0
      while (length(line) > 0) {
        if (incom) {
          o = index(line, "(*"); p = index(line, "*)")
          if (o == 0 && p == 0) { line = ""; break }
          if (o > 0 && (p == 0 || o < p)) { incom++; line = substr(line, o + 2) }
          else { incom--; line = substr(line, p + 2) }
          continue
        }
        m = first_special(line)
        if (m == 0) { out = out line; line = ""; break }
        if (substr(line, m, 1) == "\"") {
          e = string_end(line, m)
          if (e == 0) { out = out line; line = ""; break }
          out = out substr(line, 1, e); line = substr(line, e + 1); continue
        }
        if (substr(line, m, 2) == "\\*") { out = out substr(line, 1, m - 1); ncm++; cmk[ncm] = "\\*"; cmpos[ncm] = nonspace(out); line = ""; break }
        out = out substr(line, 1, m - 1) " "; ncm++; cmk[ncm] = "(*"; cmpos[ncm] = nonspace(out); line = substr(line, m + 2); incom = 1
      }
      tokenize(out)
      if (mode == "lint") lint_line()
      # every token belongs to a directive: a keyword anywhere on the line (not only first) starts a new one, so an inline
      # CHECK_DEADLOCK, INVARIANT, CONSTRAINT... after a constant is its own directive and never part of that constant value
      kept = out; cut = 0
      for (i = 1; i <= nt; i++) {
        if (tok[i] == "") continue
        if (tok[i] in iskw) {
          cur = tok[i]; nd++; dk[nd] = cur; dn[nd] = 0
          inv = (cur == "INVARIANT" || cur == "INVARIANTS")
          if (cur == "PROPERTY" || cur == "PROPERTIES") temporal = 1
          if (inv) { kept = blanked(kept, i); cut = 1 }
          continue
        }
        if (cur == "") { cur = "?"; nd++; dk[nd] = cur; dn[nd] = 0 }
        dtk[nd, ++dn[nd]] = tok[i]
        if (inv) { names[++nn] = tok[i]; kept = blanked(kept, i); cut = 1 }
      }
      if (lastbad && (cur == "CONSTANT" || cur == "CONSTANTS")) bad = 1
      if (mode == "strip" && !(cut && kept ~ /^[ \t\r]*$/)) print kept
    }
    END {
      if (mode == "names") for (i = 1; i <= nn; i++) print names[i]
      if (mode == "temporal" && temporal) print "PROPERTY"
      if (mode == "lint" && lintmsg != "") { print lintmsg; exit 4 }
      if (mode != "norm") exit
      if (bad) exit 3
      for (d = 1; d <= nd; d++) {
        k = dn[d]
        if (dk[d] != "CONSTANT" && dk[d] != "CONSTANTS") {
          s = ""; for (i = 1; i <= k; i++) s = s " " dtk[d, i]
          print "D " dk[d] s; continue
        }
        name = ""; val = ""
        for (i = 1; i <= k; i++) {
          if (dtk[d, i] ~ /^[A-Za-z_][A-Za-z0-9_]*$/ && i < k && (dtk[d, i + 1] == "=" || dtk[d, i + 1] == "<-")) {
            if (name != "") print "C " name val
            name = dtk[d, i]; val = " " dtk[d, i + 1]; i++; continue
          }
          if (name == "") { print "C ? " dtk[d, i]; continue }
          val = val " " dtk[d, i]
        }
        if (name != "") print "C " name val
      }
    }
  '
}

# cfg_lint <cfg>: prints the refusal (nothing when the CONSTANTS section is plain Name = value lines) and returns 1 when it has one
cfg_lint() {
  lm=$(cfg_tool lint "$1") && return 0
  printf '%s; models needing <- or [Module] overrides are refused by design\n' "$lm"
  return 1
}

# cfg_delta <Normal.cfg> <broken cfg>: "ok <constant>" when the broken config has the same directives as Normal.cfg and
# differs from it in exactly one CONSTANT value (comments and layout aside); otherwise "bad <what differs>", or
# "unreadable <file>" when a CONSTANTS value of either file cannot be tokenized
cfg_delta() {
  cfg_tool norm "$1" > "$TMP/delta.normal" || { echo "unreadable ${1##*/}"; return; }
  cfg_tool norm "$2" > "$TMP/delta.broken" || { echo "unreadable ${2##*/}"; return; }
  dl=$(cfg_lint "$2") || { printf 'bad %s\n' "$dl"; return; }
  awk '
    function rest(line) { return substr(line, length($1) + length($2) + 3) }
    FNR == NR { if ($1 == "D") nd[++a] = $0; else if ($1 == "C") nc[$2] = rest($0); next }
    { if ($1 == "D") bd[++b] = $0; else if ($1 == "C") bc[$2] = rest($0) }
    END {
      top = (a > b ? a : b)
      for (i = 1; i <= top; i++)
        if (nd[i] != bd[i]) { print "bad differs from Normal.cfg outside its CONSTANTS (" (bd[i] != "" ? substr(bd[i], 3) : "a directive is missing") ")"; exit }
      for (k in nc) if (!(k in bc)) { print "bad drops the constant " k; exit }
      for (k in bc) if (!(k in nc)) { print "bad adds the constant " k; exit }
      n = 0; for (k in nc) if (nc[k] != bc[k]) { n++; which = k }
      if (n == 0) { print "bad is the same as Normal.cfg: it switches no guard off"; exit }
      if (n > 1) { print "bad changes " n " constants; change exactly one (the guard)"; exit }
      print "ok " which
    }
  ' "$TMP/delta.normal" "$TMP/delta.broken"
}

# cfg_directive_refusal <cfg>: "<directive>: <what it does to the search>" for the first directive the guard does not accept,
# nothing when it accepts them all. A word that TLC does not read as the value of the directive before it counts as a directive:
# a second name after SPECIFICATION, INIT or NEXT, a second value after CHECK_DEADLOCK, or anything but a plain name.
cfg_directive_refusal() {
  directive=$(cfg_tool norm "$1" | LC_ALL=C awk '
    function is_name(w) { return w ~ /^[A-Za-z0-9_]+$/ && w !~ /^[WS]F_/ }
    $1 != "D" { next }
    $2 == "?" { print $3; exit }
    $2 == "CHECK_DEADLOCK" { if ($3 != "TRUE") { print $2 " " $3; exit } if (NF > 3) { print $4; exit } next }
    $2 !~ /^(SPECIFICATION|INIT|NEXT|INVARIANTS?)$/ { print $2; exit }
    { for (i = 3; i <= NF; i++) if (!is_name($i) || (i > 3 && $2 !~ /^INVARIANT/)) { print $i; exit } }
  ')
  case $directive in
    "") ;;
    CONSTRAINT|CONSTRAINTS) echo "$directive: TLC does not search past a state outside the constraint" ;;
    ACTION_CONSTRAINT|ACTION_CONSTRAINTS) echo "$directive: TLC leaves out every step outside the constraint" ;;
    VIEW) echo "$directive: TLC searches only one of the states that share a view" ;;
    SYMMETRY) echo "$directive: TLC searches only one of the states it takes as symmetric" ;;
    ALIAS) echo "$directive: TLC reports other values than the states it searched" ;;
    CHECK_DEADLOCK*) echo "$directive: TLC does not report a state where nothing can happen" ;;
    *) printf '%s: not a directive the guard accepts, so the search may be narrowed\n' "$directive" ;;
  esac
}

# tla_refused_word <tla file>: the first ASSUME, ASSUMPTION, AXIOM or TLCSet outside comments and strings, or nothing. As in
# TLC's parser, (* *) nests, a \* comment ends at a carriage return or a newline, and a (* before the first module header
# opens no comment in the module. A word also starts where TLC starts one: behind "WF_", "SF_", "]_", ">>_" and an operator such
# as \in, with no space between. The operators /\, \/ and // are read whole, so "/\*" opens no comment.
tla_refused_word() {
  tlc_text "$1" | LC_ALL=C awk '
    function find_word(s,   w, before) {
      while (match(s, /[A-Za-z0-9_]+/)) {
        before = substr(s, 1, RSTART - 1); w = substr(s, RSTART, RLENGTH); s = substr(s, RSTART + RLENGTH)
        if (before ~ /(\]|>>)$/) sub(/^_/, "", w)
        while (w ~ /^[WS]F_/) w = substr(w, 4)
        if (before ~ /\\$/ && match(w, /(ASSUME|ASSUMPTION|AXIOM|TLCSet)$/)) w = substr(w, RSTART)
        if (w ~ /^(ASSUME|ASSUMPTION|AXIOM|TLCSet)$/) { print w; exit }
      }
    }
    function scan(s,   opened, closed, before, mark) {
      while (s != "") {
        if (depth > 0) {
          opened = index(s, "(*"); closed = index(s, "*)")
          if (opened == 0 && closed == 0) return
          if (opened > 0 && (closed == 0 || opened < closed)) { depth++; s = substr(s, opened + 2) }
          else { depth--; s = substr(s, closed + 2) }
          continue
        }
        if (!match(s, /"|\(\*|\\\*|\\\/|\/\/|\/\\/)) { find_word(s); return }
        before = substr(s, 1, RSTART - 1); mark = substr(s, RSTART, RLENGTH); s = substr(s, RSTART + RLENGTH)
        find_word(before)
        if (index(mark, "/")) continue
        if (mark == "\\*") return
        if (mark == "(*") { depth = 1; continue }
        if (!match(s, /^([^"\\]|\\.)*"/)) { find_word(s); return }
        s = substr(s, RLENGTH + 1)
      }
    }
    !in_module && match($0, /-----* *MODULE/) {
      in_module = 1; header = RSTART
      scan(substr($0, 1, header - 1)); depth = 0; scan(substr($0, header)); next
    }
    { scan($0) }
  '
}

# tla_refusal <dir>: why the first refused .tla file under <dir> is refused, or nothing: "<file> uses <word>: <why>", its control
# character, or a line break in its path, which the line-by-line lookup below cannot carry
tla_refusal() {
  broken_path=$(cd "$1" && LC_ALL=C find . -type f -name '*.[tT][lL][aA]' -path '*
*' -print)
  if [ -n "$broken_path" ]; then
    printf '%s: the path of this .tla file holds a line break\n' "$(printf '%s' "${broken_path#./}" | tr '\n' ' ')"; return
  fi
  ( cd "$1" && LC_ALL=C find . -type f -name '*.[tT][lL][aA]' -print ) | LC_ALL=C sort | while IFS= read -r tla; do
    tla=${tla#./}
    refusal=$(control_character_refusal "$1" "$tla")
    if [ -n "$refusal" ]; then printf '%s\n' "$refusal"; break; fi
    word=$(tla_refused_word "$1/$tla")
    case $word in
      "") continue ;;
      TLCSet) why="it can stop TLC before the search is complete" ;;
      *) why="it rules out constant values, so nothing is checked for them" ;;
    esac
    printf '%s uses %s: %s\n' "$tla" "$word" "$why"
    break
  done
}

# classify <tlc output> <tlc exit code>: one line "kind|invariant|distinct states|reason"
#   kind: violated | deadlock | clean | zero | error | empty
# A run is decided only when TLC finished and its exit code agrees with what it printed. In this order:
#   126 or 127                                 error: TLC could not be started
#   above 128 (not 150 to 153, not 255)        error: TLC was interrupted (a signal), whatever it printed
#   no output                                  empty
#   150 to 153 or 255 (TLC's own parse, semantic and configuration errors)   error, with TLC's diagnostic
#   exit 0, "No error has been found", 0 states   zero
#   no "Finished in" line                      error: TLC did not finish
#   violated needs exit 12, deadlock exit 11, clean exit 0 and at least 1 distinct state; any other pairing is an error
#   a clean run whose states left on the queue are missing or not 0   error: the search is not complete. They are read from the
#   last line that is wholly "<n> states generated, <n> distinct states found, <n> states left on queue."
classify() {
  awk -v rc="${2:-0}" '
    function trim(s) { sub(/^[ \t]+/, "", s); sub(/[ \t\r]+$/, "", s); return s }
    function disagree(kind) { print "error||" distinct "|TLC output (" kind ") and exit " rc " disagree" }
    { sub(/\r$/, "") }
    /^Error: Invariant [^ ]+ is violated(\.| by the initial state:?)[ \t]*$/ { if (viol == "") { v = $0; sub(/^Error: Invariant /, "", v); sub(/ is violated.*$/, "", v); viol = v } next }
    /^Error: Deadlock reached\./ { dead = 1; next }
    /^Error: The behavior up to this point is:/ { next }
    /^Error:/ { if (err == "") { err = $0; sub(/^Error: */, "", err) } next }
    /Model checking completed\. No error has been found\./ { ok = 1 }
    /^Finished in [0-9]/ { fin = 1 }
    { if (match($0, /[0-9]+ distinct states? found/)) { s = substr($0, RSTART, RLENGTH); sub(/ .*/, "", s); distinct = s + 0; sawd = 1 } }
    /^[0-9][0-9,]* states generated, [0-9][0-9,]* distinct states found, [0-9][0-9,]* states left on queue\.$/ { queue = $(NF - 4); gsub(/,/, "", queue) }
    { if (hint == "" && $0 ~ /Encountered |configuration file|Cannot find source file|Could not parse module|is not defined|not assigned a value|File not found|Unknown operator/) hint = trim($0) }
    { if (exc == "" && $0 ~ /Exception/) exc = trim($0) }
    { if ($0 !~ /^[ \t]*$/) { last = trim($0); nb++ } }
    END {
      rc += 0
      setup = ((rc >= 150 && rc <= 153) || rc == 255)
      if (rc == 126 || rc == 127) { print "error||0|TLC could not be started (exit " rc ")"; exit }
      if (rc > 128 && !setup) { print "error||0|TLC was interrupted (exit " rc ")"; exit }
      if (nb == 0) { print "empty|||TLC produced no output"; exit }
      if (setup && err != "") {
        r = err; if (hint != "" && index(r, hint) == 0) r = r " - " hint; print "error||" distinct "|" r; exit
      }
      if (setup && viol == "" && !dead) { print "error||0|TLC did not complete: " (exc != "" ? exc : last); exit }
      if (rc == 0 && ok && !(sawd && distinct >= 1)) { print "zero||0|TLC explored 0 states"; exit }
      if (!fin) { print "error||" distinct "|TLC did not finish (no \"Finished in\" line)"; exit }
      if (viol != "") { if (rc == 12) print "violated|" viol "|" distinct "|"; else disagree("violated"); exit }
      if (dead) { if (rc == 11) print "deadlock||" distinct "|deadlock reached"; else disagree("deadlock"); exit }
      if (err != "") { disagree("error"); exit }
      if (ok && !(rc == 0 && sawd && distinct >= 1)) { disagree("clean"); exit }
      if (ok && queue == "") { print "error||" distinct "|TLC did not report the states left on its queue"; exit }
      if (ok && queue + 0 != 0) { print "error||" distinct "|TLC stopped with " queue " states left on its queue"; exit }
      if (ok) { print "clean||" distinct "|"; exit }
      print "error||0|TLC did not complete: " (exc != "" ? exc : last)
    }
  ' "$1"
}

# path_tool <path|actions> <tlc output>: the first counterexample, as one line per state (changed variables only) or as the
# list of its actions
path_tool() {
  awk -v mode="$1" -v cap="$MAX_PATH_STATES" -v maxline="$MAX_PATH_LINE" '
    function trim(s) { sub(/^[ \t]+/, "", s); sub(/[ \t\r]+$/, "", s); return s }
    { sub(/\r$/, "") }
    done { next }
    /^Error: The behavior up to this point is:/ { if (started) { done = 1 } started = 1; next }
    /^Error: Invariant [^ ]+ is violated by the initial state:?[ \t]*$/ { if (started) { done = 1; next } started = 1; ntr = 1; act[1] = "Init"; nv[1] = 0; cur = 1; next }
    !started { next }
    /^State [0-9]+: / {
      ntr++; hdr = $0; sub(/^State [0-9]+: /, "", hdr)
      if (hdr ~ /^<Initial predicate>/) a = "Init"
      else if (substr(hdr, 1, 1) == "<") { a = substr(hdr, 2); sub(/[ >].*/, "", a) }
      else a = hdr
      act[ntr] = a; nv[ntr] = 0; cur = ntr; next
    }
    /^\/\\ / && cur > 0 {
      body = substr($0, 4); eq = index(body, " = ")
      if (eq == 0) { nm = body; val = "" } else { nm = substr(body, 1, eq - 1); val = substr(body, eq + 3) }
      nv[cur]++; vn[cur, nv[cur]] = nm; vv[cur, nv[cur]] = val; next
    }
    # TLC prints the only variable of a model without "/\"
    /^[A-Za-z0-9_]+ = / && cur > 0 && nv[cur] == 0 {
      eq = index($0, " = "); nv[cur] = 1; vn[cur, 1] = substr($0, 1, eq - 1); vv[cur, 1] = substr($0, eq + 3); next
    }
    /^[ \t]*$/ { next }
    /^[ \t]/ && cur > 0 && nv[cur] > 0 { vv[cur, nv[cur]] = vv[cur, nv[cur]] " " trim($0); next }
    { done = 1 }
    END {
      if (mode == "actions") {
        s = ""
        for (i = 2; i <= ntr; i++) s = s (s == "" ? "" : ", ") act[i]
        print (s == "" ? "the initial state" : s)
        exit
      }
      for (i = 1; i <= ntr; i++) {
        s = ""
        for (j = 1; j <= nv[i]; j++) {
          nm = vn[i, j]; val = vv[i, j]
          if (i == 1 || !(nm in prev) || prev[nm] != val) s = s (s == "" ? "" : " /\\ ") nm " = " val
        }
        for (j = 1; j <= nv[i]; j++) prev[vn[i, j]] = vv[i, j]
        if (s == "") s = "(no change)"
        line = "State " i ": [" act[i] "] " s
        if (length(line) > maxline) line = substr(line, 1, maxline - 3) "..."
        L[i] = line
      }
      for (i = 1; i <= ntr; i++) {
        if (ntr > cap && i > 3 && i <= ntr - (cap - 3)) { if (i == 4) print "... (" (ntr - cap) " states omitted)"; continue }
        print L[i]
      }
    }
  ' "$2"
}

rule_named() { # rule_named <name> <newline-separated rules>
  printf '%s\n' "$2" | grep -Fx -- "$1" >/dev/null 2>&1
}

# broken_plan <dir> <config>: from the model files alone, sets BP_LABEL and BP_RUN (how the run is named), BP_CONST (the one
# constant the config changes) and BP_REFUSE (empty when the config may run, else why the pin is NOT CHECKED)
broken_plan() {
  if [ "$2" = Broken.cfg ]; then BP_LABEL="broken config"; BP_RUN=broken
  else BP_LABEL=$2; BP_RUN=${2%.cfg}; BP_RUN=broken.${BP_RUN#Broken.}; fi
  BP_CONST="" BP_REFUSE=""
  delta=$(cfg_delta "$1/Normal.cfg" "$1/$2")
  case $delta in
    "ok "*) BP_CONST=${delta#ok } ;;
    "unreadable "*) BP_REFUSE="${delta#unreadable }: cannot read its CONSTANTS" ;;
    *) BP_REFUSE="$BP_LABEL: $2 ${delta#bad }" ;;
  esac
}

# broken_run <pin> <dir> <config> <rules it may violate>: returns 0 with BR_RULE set when TLC reports one of those rules
# violated with the config, which must differ from Normal.cfg in one constant; otherwise reports the pin NOT CHECKED, 1
broken_run() {
  bpin=$1 bdir=$2 bcfg=$3 ballowed=$4
  # the config was validated in pin_refusal, before any TLC run; this only reads the plan again
  broken_plan "$bdir" "$bcfg"
  [ -z "$BP_REFUSE" ] || { not_checked "$bpin" "$BP_REFUSE"; return 1; }
  bl=$BP_LABEL brun=$BP_RUN bconst=$BP_CONST
  private_copy "$bdir" || { not_checked "$bpin" "cannot copy the model to a temp directory"; return 1; }
  tlc_run "$bpin" "$brun" "$W" Rules "$bcfg" || { not_checked "$bpin" "$TAKEN"; return 1; }
  IFS='|' read -r kind name distinct reason <<EOF
$(classify "$OUTF" "$TLC_RC")
EOF
  case $kind in
    violated)
      if rule_named "$name" "$ballowed"; then
        say "$bpin: $bl violates rule $name: $(path_tool actions "$OUTF")"
        say "$bpin: negative control: $name <- $bcfg (constant $bconst)"
        BR_RULE=$name; return 0
      fi
      if [ "$bcfg" = Broken.cfg ]; then
        say "$bpin: broken config: TLC reported $name, which Normal.cfg does not name; path:"
        path_tool path "$OUTF"
        not_checked "$bpin" "broken config violates $name, not a rule named in Normal.cfg"
      else
        say "$bpin: $bcfg: TLC reported $name, not $ballowed; path:"
        path_tool path "$OUTF"
        not_checked "$bpin" "$bcfg violates $name, not $ballowed"
      fi
      return 1 ;;
    clean)
      if [ "$bcfg" = Broken.cfg ]; then not_checked "$bpin" "broken config does not violate the rule ($distinct distinct states, no error)"
      else not_checked "$bpin" "$bcfg does not violate $ballowed ($distinct distinct states, no error)"; fi
      return 1 ;;
    deadlock)
      say "$bpin: $bl: deadlock; path to it:"
      path_tool path "$OUTF"
      not_checked "$bpin" "$bl: deadlock reached, no rule violation"; return 1 ;;
    *) not_checked "$bpin" "$bl: $reason"; return 1 ;;
  esac
}

# pin_refusal <dir> <label>: sets PREFUSE (empty when TLC may run) and RULES, for every refusal that comes before any TLC run
pin_refusal() {
  PREFUSE="" PWHOLE="" RULES=""
  for f in Rules.tla Normal.cfg Broken.cfg Property.md; do
    [ -f "$1/$f" ] || { PREFUSE="$f not found in $2"; return; }
  done
  bad=$(first_irregular "$1")
  [ -z "$bad" ] || { PREFUSE="$bad in $2 is a symlink or not a regular file; the model directory may hold regular files only"; return; }
  PREFUSE=$(control_character_refusal "$1" Normal.cfg)
  [ -z "$PREFUSE" ] || return
  [ -z "$(cfg_tool temporal "$1/Normal.cfg")" ] || { PREFUSE="Normal.cfg names a temporal PROPERTY: the guard checks safety invariants only"; return; }
  narrowed=$(cfg_directive_refusal "$1/Normal.cfg")
  [ -z "$narrowed" ] || { PREFUSE="Normal.cfg uses $narrowed"; return; }
  PREFUSE=$(tla_refusal "$1")
  [ -z "$PREFUSE" ] || return
  RULES=$(cfg_tool names "$1/Normal.cfg")
  [ -n "$RULES" ] || { PREFUSE="Normal.cfg names no INVARIANT"; return; }
  if [ -n "${TLC_EVIDENCE_DIR:-}" ]; then
    evp=$(phys_path "$TLC_EVIDENCE_DIR"); mdp=$(cd "$1" && pwd -P)
    case "$evp/" in "$mdp/"*) PREFUSE="TLC_EVIDENCE_DIR is inside the model directory"; return ;; esac
  fi
  # Normal.cfg's CONSTANTS must be plain bindings before any TLC run (every Broken config follows below)
  nl=$(cfg_lint "$1/Normal.cfg") || { PREFUSE="Normal.cfg $nl"; return; }
  # every Broken config the pin can use is validated here too, whichever rule Broken.cfg turns out to violate: a refusal that
  # the model files decide is never made after a TLC run
  for bc in Broken.cfg $(for r in $RULES; do [ -f "$1/Broken.$r.cfg" ] && printf 'Broken.%s.cfg\n' "$r"; done); do
    PREFUSE=$(control_character_refusal "$1" "$bc")
    [ -z "$PREFUSE" ] || return
    broken_plan "$1" "$bc"
    [ -z "$BP_REFUSE" ] || { PREFUSE=$BP_REFUSE; return; }
  done
  # the rule-to-control mapping, also decided from the files: one generic Broken.cfg covers a single-rule pin only; a pin with
  # several rules needs a Broken.<rule>.cfg for every one of them, so missing ones are refused here, before any TLC run
  nr=0 lacking="" missing=""
  for r in $RULES; do
    nr=$((nr + 1))
    [ -f "$1/Broken.$r.cfg" ] && continue
    lacking="$lacking${lacking:+, }$r" missing="$missing${missing:+, }Broken.$r.cfg"
  done
  if [ "$nr" -gt 1 ] && [ -n "$lacking" ]; then
    PREFUSE="no broken config for $lacking: add $missing (each is Normal.cfg with the guard of its rule switched off)" PWHOLE=1
  fi
}

# witness_run <pin> <dir> <label> [seconds]: the witness, in the normal bounds. Sets WIT to reached (OUTF holds TLC's output),
# unreached (a clean, finished search never met it), undecided, or blocked (no run was made), and WHY unless it is reached
witness_run() {
  private_copy "$2" || { WIT=blocked WHY="cannot copy $3 to a temp directory"; return; }
  printf -- '---- MODULE TlcWitnessCheck ----\nEXTENDS Rules\nNotWitness == ~Witness\n====\n' > "$W/TlcWitnessCheck.tla"
  { cfg_tool strip "$2/Normal.cfg"; printf 'INVARIANT NotWitness\n'; } > "$W/Witness.cfg"
  RUN_LIMIT=${4:-}
  tlc_run "$1" witness "$W" TlcWitnessCheck Witness.cfg; started=$?
  RUN_LIMIT=""
  [ "$started" -eq 0 ] || { WIT=blocked WHY=$TAKEN; return; }
  IFS='|' read -r kind name distinct reason <<EOF
$(classify "$OUTF" "$TLC_RC")
EOF
  WIT=undecided
  case $kind in
    violated)
      if [ "$name" = NotWitness ]; then WIT=reached; else WHY="TLC reported $name, not NotWitness"; fi ;;
    clean) WIT=unreached WHY="the normal bounds never reach it ($distinct distinct states)" ;;
    *)
      WHY=$reason
      [ -z "${4:-}" ] || [ "$TLC_RC" -ne 137 ] || WHY="$WHY; the limit of this run is $4 seconds" ;;
  esac
}

scenario_limit() {
  case ${TLC_SCENARIO_LIMIT_SEC:-} in
    ""|*[!0-9]*) echo 300; return ;;
  esac
  seconds=${TLC_SCENARIO_LIMIT_SEC#"${TLC_SCENARIO_LIMIT_SEC%%[!0]*}"}
  echo "${seconds:-300}"
}

# scenario_after_violation <pin> <dir> <label>: prints one line; it never decides the pin
scenario_after_violation() {
  witness_run "$1" "$2" "$3" "$(scenario_limit)"
  case $WIT in
    reached) say "$1: scenario after the violation: reached" ;;
    unreached) say "$1: scenario after the violation: not reached ($(oneline "$WHY"))" ;;
    *) say "$1: scenario after the violation: not established ($(oneline "$WHY"))" ;;
  esac
}

check_pin() {
  pin=$1 dir=$2 label=$3
  pin_refusal "$dir" "$label"
  if [ -n "$PWHOLE" ]; then NOTC=$((NOTC + 1)); say "$pin: NOT CHECKED ($PREFUSE)"; return; fi
  [ -z "$PREFUSE" ] || { not_checked "$pin" "$PREFUSE"; return; }
  rules=$RULES
  EVDIR=""
  if [ -n "${TLC_EVIDENCE_DIR:-}" ]; then
    EVDIR=${evp:-$TLC_EVIDENCE_DIR}
    mkdir -p "$EVDIR" 2>/dev/null
  fi
  # the checker is prepared before the pin's first line (main prepares it before the first pin's), so its identity lines come
  # before every "<pin>:" line
  modelline="$pin: model in $label, rule: $(printf '%s' "$rules" | tr '\n' ' ' | sed 's/ $//')"
  if ! prepare_runner; then say "$modelline"; not_checked "$pin" "$RUNNER_WHY"; return; fi
  say "$modelline"

  # 1. normal configuration
  private_copy "$dir" || { not_checked "$pin" "cannot copy $label to a temp directory"; return; }; w=$W
  tlc_run "$pin" normal "$w" Rules Normal.cfg || { not_checked "$pin" "$TAKEN"; return; }
  IFS='|' read -r kind name distinct reason <<EOF
$(classify "$OUTF" "$TLC_RC")
EOF
  case $kind in
    clean) say "$pin: normal config: no rule violated ($distinct distinct states)" ;;
    violated)
      broken_rule=$name normal_out=$OUTF
      scenario_after_violation "$pin" "$dir" "$label"
      say "$pin: normal config: rule $broken_rule is violated; counterexample path:"
      path_tool path "$normal_out"
      violated "$pin"; return ;;
    deadlock)
      say "$pin: normal config: deadlock; path to it:"
      path_tool path "$OUTF"
      not_checked "$pin" "normal config: deadlock reached"; return ;;
    *) not_checked "$pin" "normal config: $reason"; return ;;
  esac

  # 2. the witness, in the normal bounds
  witness_run "$pin" "$dir" "$label"
  case $WIT in
    reached) say "$pin: witness reached in the normal bounds: $(path_tool actions "$OUTF")" ;;
    blocked) not_checked "$pin" "$WHY"; return ;;
    *) not_checked "$pin" "witness never reached: $WHY"; return ;;
  esac

  # 3. the negative controls: Broken.cfg must violate a named rule; each rule it does not violate needs Broken.<rule>.cfg
  broken_run "$pin" "$dir" Broken.cfg "$rules" || return
  credited=$BR_RULE
  for r in $rules; do
    rule_named "$r" "$credited" && continue
    [ -f "$dir/Broken.$r.cfg" ] || { not_checked "$pin" "no broken config violates $r: add Broken.$r.cfg (Normal.cfg with the guard of $r switched off)"; return; }
    broken_run "$pin" "$dir" "Broken.$r.cfg" "$r" || return
    credited=$(printf '%s\n%s' "$credited" "$BR_RULE")
  done

  holds "$pin"
}

# the checker is prepared once, before any pin's first line, so its identity lines precede every "<pin>:" line in every
# invocation, including one whose first pin is refused before TLC runs; a failure is reported per pin by check_pin
# when some pin gets as far as TLC; a pin refused before TLC alone prepares nothing
pp_run=""
set -- "$@"
if [ $# -eq 1 ]; then pin_refusal "$SELF" x; [ -n "$PREFUSE" ] || pp_run=1
else
  i=1
  while [ $i -lt $# ]; do
    eval "pd=\${$((i + 1))}"
    pin_refusal "$pd" x; [ -n "$PREFUSE" ] || pp_run=1
    i=$((i + 2))
  done
fi
[ -z "$pp_run" ] || prepare_runner || true

# the pairs
if [ $# -eq 1 ]; then
  check_pin "$1" "$SELF" "the script's directory"
else
  while [ $# -gt 0 ]; do
    check_pin "$1" "$2" "$2"
    shift 2
  done
fi

FINISHED=1
if [ "$VIOL" -gt 0 ]; then exit 1; fi
if [ "$NOTC" -gt 0 ]; then exit 2; fi
exit 0
