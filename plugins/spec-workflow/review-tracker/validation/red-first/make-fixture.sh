#!/bin/sh
# Create a fixture repo for one validation build: the intervals stub, its approved spec and plan, one commit on main.
# usage: sh make-fixture.sh <new directory>
set -eu
[ $# -eq 1 ] || { echo "usage: sh make-fixture.sh <new directory>" >&2; exit 2; }
KIT=$(cd "$(dirname "$0")" && pwd)
DIR=$1
[ ! -e "$DIR" ] || { echo "$DIR already exists" >&2; exit 2; }
mkdir -p "$DIR/.claude/specs" "$DIR/src"
cp "$KIT/fixture/package.json" "$KIT/fixture/README.md" "$DIR/"
cp "$KIT/fixture/src/intervals.mjs" "$DIR/src/"
cp "$KIT/fixture/specs/intervals.md" "$KIT/fixture/specs/intervals.plan.md" "$DIR/.claude/specs/"
git -C "$DIR" init -q -b main
git -C "$DIR" config user.email fixture@example.invalid
git -C "$DIR" config user.name fixture
git -C "$DIR" config commit.gpgsign false
git -C "$DIR" add -A
git -C "$DIR" commit -qm "intervals: stub, spec and plan"
echo "$DIR"
