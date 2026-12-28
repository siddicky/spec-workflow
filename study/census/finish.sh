#!/bin/bash
# Labels every finished month that has no result yet.   finish.sh <dir>
shopt -s nullglob; cd "$(dirname "$0")"; for d in "$1"/*.done; do m=$(basename "$d" .done); [ -f "$1/$m.json" ] || python3 label.py "$1" "$m"; done
