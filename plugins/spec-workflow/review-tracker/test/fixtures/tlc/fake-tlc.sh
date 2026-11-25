#!/bin/sh
# A fake TLC for test-tlc-check.sh (TLC_CMD): replays a captured TLC output instead of running TLC.
# Run by tlc-check.sh as `$TLC_CMD <tlc args>` in the run's temp copy of the model directory. The copy holds a file
# `replay.map`, one line per config: `<config file> <fixture>`, where <fixture> is a name in $FAKE_FIXTURES (its .out is
# printed and its .rc is the exit code), an absolute path without the extension, or `empty` (no output, exit 1).
# $FAKE_LOG, when set, gets one line per call: the directory, the arguments and the names of the files in it.
cfg=""; mod=""; prev=""
for a in "$@"; do
  case $prev in -config) cfg=$a ;; esac
  prev=$a
  mod=$a
done
if [ -n "${FAKE_LOG:-}" ]; then
  printf 'cwd=%s args=%s files=%s\n' "$(pwd -P)" "$*" "$(LC_ALL=C ls -A | tr '\n' ' ' | sed 's/ $//')" >> "$FAKE_LOG"
  case $cfg in Witness.cfg) cp Witness.cfg "$FAKE_LOG.witness.cfg"; cp "$mod.tla" "$FAKE_LOG.witness.tla" ;; esac
fi
fx=$(awk -v c="$cfg" '$1 == c { print $2; exit }' replay.map 2>/dev/null)
if [ -z "$fx" ]; then echo "fake-tlc: no fixture mapped for config '$cfg'" >&2; exit 99; fi
[ "$fx" = empty ] && exit 1
case $fx in /*) f=$fx ;; *) f=$FAKE_FIXTURES/$fx ;; esac
cat "$f.out"
exit "$(cat "$f.rc")"
