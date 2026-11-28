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
#   Broken.<R>.cfg  optional, one per rule R: needed for every rule of Normal.cfg that Broken.cfg does not violate (TLC stops
#                at the first violation, so one broken config credits one rule). Same one-constant rule as Broken.cfg.
#   <body>.tla   the model body (the actions), whatever Rules EXTENDS.
# The directory may hold regular files only: a symlink (or fifo, socket) anywhere in it makes the pin NOT CHECKED, because
# the runner writes its own files next to the copy of the model and a link could aim one of those writes elsewhere.
# Normal.cfg and Broken.cfg: one directive per line (an INVARIANT on the same line as another keyword is not understood).
#
# Per pin, three TLC runs, each in its own private temp copy of the directory (nothing is written to the repo):
#   1. normal   Rules + Normal.cfg. Holds only if TLC completed with no error and explored at least one state.
#               A violated rule -> VIOLATED, with the counterexample path.
#   2. witness  Normal.cfg with its INVARIANT lines dropped and `NotWitness == ~Witness` as the only invariant. Reached
#               only if TLC reports NotWitness violated. Otherwise the model proves nothing (it may have no retries at all).
#   3. broken   Rules + Broken.cfg. Must violate a rule named in Normal.cfg. Deadlock, parse error, another invariant or a
#               clean pass do not count. Then, for each rule Broken.cfg did not violate, Rules + Broken.<rule>.cfg, which
#               must violate that rule. Every rule needs its own negative control, or the pin is NOT CHECKED.
# The runner reads TLC's "Error: Invariant <name> is violated." lines. It never trusts TLC's exit code or its summary line:
# with -continue TLC prints its violations, then "No error has been found", and exits 0. It never passes -continue.
# A clean run also needs TLC's exit code to be 0: "No error has been found" from a process that exited otherwise is an error.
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
#   TLC_CMD               test hook: replaces the whole TLC invocation; run as `$TLC_CMD <tlc args>` with the current
#                         directory set to the run's temp copy. No java, jar or docker is needed then.
#   TMPDIR                where the temp copies go (removed on exit)
#   TLC_EVIDENCE_DIR      when set, the complete output and exit code of every TLC run are kept there, as
#                         <pin>.<run>.out and <pin>.<run>.rc (run: normal, witness, broken, broken.<rule>). It must not be
#                         inside the model directory (the recording script puts it beside the guards file).
# Detail lines the recording script reads: "tlc-check: checker ..." (which TLC ran, and how), "<pin>: witness reached ...",
# "<pin>: negative control: <rule> <- <config> (constant <name>)".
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
JAR=""
RUN_N=0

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
cleanup() { rm -rf "$TMP"; [ -n "$FINISHED" ] || exit 2; }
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
    say "tlc-check: checker custom (TLC_CMD) mode custom"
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
  else
    say "tlc-check: TLC 2.19 (tla2tools $TLA_VERSION) with local java"
  fi
  jsha=$(sha256_of "$JAR")
  pinned=""; [ "$jsha" = "$TLA_SHA256" ] && pinned=" (tla2tools $TLA_VERSION)"
  image=""; [ "$MODE" = container ] && image=" $TLC_IMAGE"
  say "tlc-check: checker jar sha256 $jsha$pinned mode $MODE$image"
  RUNNER_READY=ok
  return 0
}

# run_tlc <workdir> <module> <config> <outfile>: TLC with the workdir as its current directory and metadir
run_tlc() {
  wd=$1 mod=$2 cfg=$3 out=$4
  case $MODE in
    custom)
      ( cd "$wd" && $TLC_CMD -workers 1 -metadir states -config "$cfg" "$mod" ) >"$out" 2>&1 </dev/null ;;
    local)
      ( cd "$wd" && java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -workers 1 -metadir states -config "$cfg" "$mod" ) >"$out" 2>&1 </dev/null ;;
    container)
      docker run --rm --network none --user "$(id -u):$(id -g)" -v "$wd:/work" -v "$JAR:/opt/tla2tools.jar:ro" -w /work \
        "$TLC_IMAGE" java -XX:+UseParallelGC -cp /opt/tla2tools.jar tlc2.TLC -workers 1 -metadir states -config "$cfg" "$mod" >"$out" 2>&1 </dev/null ;;
  esac
  TLC_RC=$?
}

# keep_evidence <pin> <run name>: the last run's complete output and exit code, into $TLC_EVIDENCE_DIR when it is set
keep_evidence() {
  [ -n "${TLC_EVIDENCE_DIR:-}" ] || return 0
  mkdir -p "$TLC_EVIDENCE_DIR" 2>/dev/null && cp "$OUTF" "$TLC_EVIDENCE_DIR/$1.$2.out" 2>/dev/null &&
    printf '%s\n' "$TLC_RC" > "$TLC_EVIDENCE_DIR/$1.$2.rc"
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

# cfg_tool <names|strip|norm> <cfg>: names -> the INVARIANT names, one per line; strip -> the cfg without its INVARIANT lines;
# norm -> the cfg without comments, one line per directive ("D <keyword> <tokens>") and one per constant ("C <name> <op value>")
cfg_tool() {
  awk -v mode="$1" '
    BEGIN {
      n = split("INIT NEXT SPECIFICATION INVARIANT INVARIANTS PROPERTY PROPERTIES CONSTANT CONSTANTS CONSTRAINT CONSTRAINTS ACTION_CONSTRAINT ACTION_CONSTRAINTS SYMMETRY VIEW ALIAS POSTCONDITION CHECK_DEADLOCK TERMINAL", kw, " ")
      for (i = 1; i <= n; i++) iskw[kw[i]] = 1
      inv = 0; incom = 0
    }
    {
      line = $0; out = ""
      while (length(line) > 0) {
        if (incom) { p = index(line, "*)"); if (p == 0) { line = ""; break } line = substr(line, p + 2); incom = 0; continue }
        p1 = index(line, "(*"); p2 = index(line, "\\*")
        if (p2 > 0 && (p1 == 0 || p2 < p1)) { out = out substr(line, 1, p2 - 1); line = ""; break }
        if (p1 > 0) { out = out substr(line, 1, p1 - 1) " "; line = substr(line, p1 + 2); incom = 1; continue }
        out = out line; line = ""
      }
      nt = split(out, tok, /[ \t\r]+/)
      first = ""; fi = 0
      for (i = 1; i <= nt; i++) if (tok[i] != "") { first = tok[i]; fi = i; break }
      if (first != "" && (first in iskw)) { cur = first; nd++; dk[nd] = first; dt[nd] = ""; st = fi + 1 } else st = fi
      if (cur != "" && first != "") for (i = st; i <= nt; i++) if (tok[i] != "") dt[nd] = dt[nd] " " tok[i]
      drop = 0
      if (first != "" && (first in iskw)) {
        inv = (first == "INVARIANT" || first == "INVARIANTS")
        if (inv) { drop = 1; for (i = fi + 1; i <= nt; i++) if (tok[i] != "") names[++nn] = tok[i] }
      } else if (inv && first != "") {
        drop = 1
        for (i = fi; i <= nt; i++) if (tok[i] != "") names[++nn] = tok[i]
      }
      if (mode == "strip" && !drop) print $0
    }
    END {
      if (mode == "names") for (i = 1; i <= nn; i++) print names[i]
      if (mode != "norm") exit
      for (d = 1; d <= nd; d++) {
        if (dk[d] != "CONSTANT" && dk[d] != "CONSTANTS") { print "D " dk[d] dt[d]; continue }
        t = dt[d]; gsub(/<-/, " <- ", t); gsub(/=/, " = ", t)
        m = split(t, ct, /[ \t]+/); k = 0
        for (i = 1; i <= m; i++) if (ct[i] != "") c[++k] = ct[i]
        name = ""; val = ""
        for (i = 1; i <= k; i++) {
          if (c[i] ~ /^[A-Za-z_][A-Za-z0-9_]*$/ && i < k && (c[i + 1] == "=" || c[i + 1] == "<-")) {
            if (name != "") print "C " name val
            name = c[i]; val = " " c[i + 1]; i++; continue
          }
          if (name == "") { print "C ? " c[i]; continue }
          val = val " " c[i]
        }
        if (name != "") print "C " name val
      }
    }
  ' "$2"
}

# cfg_delta <Normal.cfg> <broken cfg>: "ok <constant>" when the broken config has the same directives as Normal.cfg and
# differs from it in exactly one CONSTANT value (comments and layout aside); otherwise "bad <what differs>"
cfg_delta() {
  { cfg_tool norm "$1" > "$TMP/delta.normal" && cfg_tool norm "$2" > "$TMP/delta.broken"; } || { echo "bad cannot be read"; return; }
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

# classify <tlc output> [<tlc exit code>]: one line "kind|invariant|distinct states|reason"
#   kind: violated | deadlock | clean | zero | error | empty. clean also needs the exit code to be 0.
classify() {
  awk -v rc="${2:-0}" '
    function trim(s) { sub(/^[ \t]+/, "", s); sub(/[ \t\r]+$/, "", s); return s }
    { sub(/\r$/, "") }
    /^Error: Invariant [^ ]+ is violated(\.| by the initial state:?)[ \t]*$/ { if (viol == "") { v = $0; sub(/^Error: Invariant /, "", v); sub(/ is violated.*$/, "", v); viol = v } next }
    /^Error: Deadlock reached\./ { dead = 1; next }
    /^Error: The behavior up to this point is:/ { next }
    /^Error:/ { if (err == "") { err = $0; sub(/^Error: */, "", err) } next }
    /Model checking completed\. No error has been found\./ { ok = 1 }
    { if (match($0, /[0-9]+ distinct states? found/)) { s = substr($0, RSTART, RLENGTH); sub(/ .*/, "", s); distinct = s + 0; sawd = 1 } }
    { if (hint == "" && $0 ~ /Encountered |configuration file|Cannot find source file|Could not parse module|is not defined|not assigned a value|File not found|Unknown operator/) hint = trim($0) }
    { if (exc == "" && $0 ~ /Exception/) exc = trim($0) }
    { if ($0 !~ /^[ \t]*$/) { last = trim($0); nb++ } }
    END {
      if (nb == 0) { print "empty|||TLC produced no output"; exit }
      if (viol != "") { print "violated|" viol "|" distinct "|"; exit }
      if (dead) { print "deadlock||" distinct "|deadlock reached"; exit }
      if (err != "") { r = err; if (hint != "" && index(r, hint) == 0) r = r " - " hint; print "error||" distinct "|" r; exit }
      if (ok && rc != 0) { print "error||" distinct "|TLC reported no error but exited " rc; exit }
      if (ok) { if (sawd && distinct >= 1) print "clean||" distinct "|"; else print "zero||0|TLC explored 0 states"; exit }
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

# broken_run <pin> <dir> <config> <rules it may violate>: returns 0 with BR_RULE set when TLC reports one of those rules
# violated with the config, which must differ from Normal.cfg in one constant; otherwise reports the pin NOT CHECKED, 1
broken_run() {
  bpin=$1 bdir=$2 bcfg=$3 ballowed=$4
  if [ "$bcfg" = Broken.cfg ]; then bl="broken config"; brun=broken
  else bl=$bcfg; brun=${bcfg%.cfg}; brun=broken.${brun#Broken.}; fi
  delta=$(cfg_delta "$bdir/Normal.cfg" "$bdir/$bcfg")
  case $delta in
    "ok "*) bconst=${delta#ok } ;;
    *) not_checked "$bpin" "$bl: $bcfg ${delta#bad }"; return 1 ;;
  esac
  private_copy "$bdir" || { not_checked "$bpin" "cannot copy the model to a temp directory"; return 1; }
  run_tlc "$W" Rules "$bcfg" "$OUTF"; keep_evidence "$bpin" "$brun"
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

check_pin() {
  pin=$1 dir=$2 label=$3
  for f in Rules.tla Normal.cfg Broken.cfg; do
    [ -f "$dir/$f" ] || { not_checked "$pin" "$f not found in $label"; return; }
  done
  bad=$(first_irregular "$dir")
  [ -z "$bad" ] || { not_checked "$pin" "$bad in $label is a symlink or not a regular file; the model directory may hold regular files only"; return; }
  rules=$(cfg_tool names "$dir/Normal.cfg")
  [ -n "$rules" ] || { not_checked "$pin" "Normal.cfg names no INVARIANT"; return; }
  say "$pin: model in $label, rule: $(printf '%s' "$rules" | tr '\n' ' ' | sed 's/ $//')"
  if ! prepare_runner; then not_checked "$pin" "$RUNNER_WHY"; return; fi

  # 1. normal configuration
  private_copy "$dir" || { not_checked "$pin" "cannot copy $label to a temp directory"; return; }; w=$W
  run_tlc "$w" Rules Normal.cfg "$OUTF"; keep_evidence "$pin" normal
  IFS='|' read -r kind name distinct reason <<EOF
$(classify "$OUTF" "$TLC_RC")
EOF
  case $kind in
    clean) say "$pin: normal config: no rule violated ($distinct distinct states)" ;;
    violated)
      say "$pin: normal config: rule $name is violated; counterexample path:"
      path_tool path "$OUTF"
      violated "$pin"; return ;;
    deadlock)
      say "$pin: normal config: deadlock; path to it:"
      path_tool path "$OUTF"
      not_checked "$pin" "normal config: deadlock reached"; return ;;
    *) not_checked "$pin" "normal config: $reason"; return ;;
  esac

  # 2. the witness, in the normal bounds
  private_copy "$dir" || { not_checked "$pin" "cannot copy $label to a temp directory"; return; }; w=$W
  printf -- '---- MODULE TlcWitnessCheck ----\nEXTENDS Rules\nNotWitness == ~Witness\n====\n' > "$w/TlcWitnessCheck.tla"
  { cfg_tool strip "$dir/Normal.cfg"; printf 'INVARIANT NotWitness\n'; } > "$w/Witness.cfg"
  run_tlc "$w" TlcWitnessCheck Witness.cfg "$OUTF"; keep_evidence "$pin" witness
  IFS='|' read -r kind name distinct reason <<EOF
$(classify "$OUTF" "$TLC_RC")
EOF
  if [ "$kind" = violated ] && [ "$name" = NotWitness ]; then
    say "$pin: witness reached in the normal bounds: $(path_tool actions "$OUTF")"
  else
    case $kind in
      clean) why="the normal bounds never reach it ($distinct distinct states)" ;;
      violated) why="TLC reported $name, not NotWitness" ;;
      *) why=$reason ;;
    esac
    not_checked "$pin" "witness never reached: $why"; return
  fi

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
