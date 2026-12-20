#!/bin/sh
# Prefilter in front of no-test-run.mjs, the PreToolUse hook of every Claude lane: starting Node for each Bash call costs more
# than the check. Usage: no-test-run.sh <node> <no-test-run.mjs>, the hook event on standard input.
#
# This only skips Node for an event the Node script would certainly allow. no-test-run.mjs blocks in three cases and nothing else:
#   1. a word ending in node-tests.sh together with a word --all;
#   2. a word --test after a word ending in node;
#   3. a word ending in run-all.sh or ordinary-suite.sh.
# Both need those spellings as contiguous text in a word. A word is the command text with its quote characters (" ' `)
# removed, and the command sits in the event JSON with `"` and `\` escaped, so deleting every quote, backtick and backslash
# from the event leaves each such word contiguous. Only a \uXXXX escape can spell a character without showing it, so any event
# holding `\u` goes to Node. The match is case-insensitive (Node's is not): that can only send more events to Node.
# Needed in the text: (node-tests.sh and --all) or (--test and node) or run-all.sh or ordinary-suite.sh. Anything else cannot be blocked and is allowed with
# no output, as Node does. If anything is unsure (no temp file), Node gets the event.
node=$1
script=$2
LC_ALL=C
export LC_ALL
t=$(mktemp "${TMPDIR:-/tmp}/no-test-run.XXXXXX") || exec "$node" "$script"
trap 'rm -f "$t"' EXIT
trap 'exit 1' HUP INT TERM
cat >"$t"
low=$(tr -d '\000' <"$t" | tr 'A-Z' 'a-z')
run_node() {
  "$node" "$script" <"$t"
  exit $?
}
case $low in
  *'\u'*) run_node ;;
esac
s=$(printf %s "$low" | tr -d '\042\047\140\134')
case $s in
  *run-all.sh*|*ordinary-suite.sh*|*rt_s01_heavy*) run_node ;;
esac
case $s in
  *node-tests.sh*) case $s in *--all*) run_node ;; esac ;;
esac
case $s in
  *--test*) case $s in *node*) run_node ;; esac ;;
esac
exit 0
