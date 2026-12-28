#!/bin/bash
# run-months.sh <outdir> <jobs> <month>...   One month at a time; a finished month is skipped, so it can be restarted.
out=$1; jobs=$2; shift 2; bin=$(dirname "$0")/extract/target/release/census-extract; mkdir -p "$out"
for m in "$@"; do
  [ -f "$out/$m.done" ] && continue
  "$bin" hours "$out" "$jobs" "$m" | tee -a "$out/log" && "$bin" pushes "$out" "$m" | tee -a "$out/log" && date -u +%FT%TZ > "$out/$m.done"
done
