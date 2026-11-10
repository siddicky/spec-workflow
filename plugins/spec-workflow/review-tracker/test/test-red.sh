#!/bin/zsh
# Contract test for the red-first test phase of spec-ralph builds (impl.mjs): pins in the plan ("## Pins",
# "## Test runner"), the red iteration and its validity rules, the red review, green iterations with frozen red
# tests, disputes, the harness facts, gate-finding tasks run red-first, merge-level pins in the gate's AC list, and
# the removed judgments (check strength, mirror tests, path intent).
# Hand-written result.json files stand in for lane-iter and the attester (test-runners.sh covers the real runner).
# Usage: zsh test-red.sh      (lives OUTSIDE $T — the script wipes $T)
set -u
TD=${0:A:h}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
SERVER=$TD/../server
T=$(cd /tmp && pwd -P)/rt-red   # real path: the tracker records realpaths
rm -rf $T && mkdir -p $T/srv $T/state $T/plans
cp $SERVER/review-tracker.mjs $SERVER/jev.mjs $SERVER/impl.mjs $SERVER/prompts.mjs $SERVER/jev-integrity.mjs $SERVER/test-paths.mjs $T/srv/ && ln -s $SERVER/node_modules $T/srv/node_modules
export REVIEW_TRACKER_JEV_FAKE=1 REVIEW_TRACKER_STATE_DIR=$T/state REVIEW_TRACKER_COMPANION_ROOT=$TD/../companions SPEC_RALPH_SERVER_ROOT=$TD/..
unset SPEC_RALPH_EXECUTOR_CMD
PATHENV="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

rt() {
  local tool=$1 args=$2
  ( printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}'
    sleep 0.15
    printf '%s\n' "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"$tool\",\"arguments\":$args}}"
    sleep 0.5 ) | "$NODE" $T/srv/review-tracker.mjs 2>>$T/stderr.log \
    | jq -r 'select(.id==2) | if .error then "JSONRPC-ERROR: \(.error.message)" elif .result.isError then "TOOL-ERROR: \(.result.content[0].text)" else .result.content[0].text end'
}
pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print -r -- "PASS: $1"; else fail=$((fail+1)); print -r -- "FAIL: $1"; print -r -- "  want: $2"; print -r -- "  got: ${3:0:900}"; fi }
checkeq() { if [[ "$3" == "$2" ]]; then pass=$((pass+1)); print -r -- "PASS: $1"; else fail=$((fail+1)); print -r -- "FAIL: $1"; print -r -- "  want exactly: $2"; print -r -- "  got: ${3:0:900}"; fi }
checknot() { if [[ "$3" != *"$2"* ]]; then pass=$((pass+1)); print -r -- "PASS: $1"; else fail=$((fail+1)); print -r -- "FAIL: $1"; print -r -- "  must NOT contain: $2"; print -r -- "  got: ${3:0:900}"; fi }

mkrepo() { # mkrepo <dir>
  rm -rf $1 && mkdir -p $1 && git -C $1 init -q -b main && git -C $1 config user.email t@t && git -C $1 config user.name t && git -C $1 config commit.gpgsign false
  print x > $1/README.md; git -C $1 add -A; git -C $1 commit -qm init
}
# The toy plan: five steps, tests are sh scripts (so the runner tests need no test framework).
#   T-1 delivers AC-1 alone (pins P-1.1, P-1.2), T-2 AC-2 alone (no test: refactor), AC-3 is delivered by steps 3
#   and 4 (pin P-3.1 goes to no task), T-4 AC-4 alone (pin P-4.1 on a check that runs no test), T-5 AC-5 alone.
mkpinplan() { # mkpinplan <file> [pins section body|none] [extra sections]
  local pins=${2:-}
  [[ -z $pins ]] && pins='- P-1.1 add(2, 3) returns 5
- **P-1.2**: add rejects a string argument
    with a TypeError
- P-3.1 the cli prints the sum of its two arguments
- P-4.1 wire registers add and mul
- AC-2: no test: refactor — mul is moved, its behaviour does not change'
  cat > $1 <<EOF
# pin plan
> Status: APPROVED by user on 2026-11-09

## Steps

1. **Write add.** Create \`src/add.py\` with add().
   Depends on: none
2. **Move mul.** Move mul() to \`src/mul.py\`.
   Depends on: none
3. **Write cli.** Create \`src/cli.py\`.
   Depends on: none
4. **Wire it up.** Create \`src/wire.py\`.
   Depends on: step 3
5. **Write docs.** Describe the project in \`docs.md\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`sh tests/test_add.sh\` |
| AC-2 | 2 | \`sh tests/test_mul.sh\` |
| AC-3 | 3, 4 | \`sh tests/test_cli.sh\` |
| AC-4 | 4 | \`test -f src/wire.py\` |
| AC-5 | 5 | \`sh tests/test_docs.sh\` |

## Verification

- \`test -f README.md\` exists.
EOF
  [[ $pins != none ]] && print -r -- "
## Pins

$pins" >> $1
  [[ -n ${3:-} ]] && print -r -- "
$3" >> $1
  return 0
}
create() { # create <repo dir> <plan file> [extra create args] -> prints the run id; the full result is in $T/create.out
  rt create_impl_run "$(jq -nc --arg p $2 --arg r $1 --arg pe "$PATHENV" --argjson x "${3:-{\}}" '{plan_path:$p,repo:$r,path_env:$pe,setup_cmds:[]} + $x')" > $T/create.out
  jq -r '.run_id // empty' $T/create.out 2>/dev/null
}
TJ() { jq -r "$2" $1/.spec-ralph/tracker.json; }
PREVIEW=$TD/../../skills/spec-flow/scripts/preview_plan.mjs

print "== R1: pins in the plan =="
R1=$T/r1; mkrepo $R1
mkpinplan $T/plans/pins.plan.md '- P-1.1 add(2, 3) returns 5
- **P-1.2**: add rejects a string argument
    with a TypeError
- `P-3.1` — the cli prints the sum of its two arguments
- P-4.1 wire registers add and mul
- AC-2: no test: refactor — mul is moved, its behaviour does not change
- P-9.1 names an AC that is not in the table
- P-1.1 a second pin with the same id
- P-7 an id without a pin number
- P-1.3
- AC-5: no test: because — not one of the kinds
- AC-8: no test: docs — an AC that is not in the table' '## Test runner

Run single test files with `sh {files}`.'
RID1=$(create $R1 $T/plans/pins.plan.md); OUT1=$(<$T/create.out)
check "a plan with pins is accepted" "i-" "$RID1"
checkeq "pins attach to the task of the single step that delivers the AC" '["P-1.1","P-1.2"]' "$(TJ $R1 '.tasks[0].pins|map(.id)' | jq -c .)"
checkeq "…each with its AC and behaviour (a continuation line is joined, markers are dropped)" 'AC-1|add rejects a string argument with a TypeError' "$(TJ $R1 '.tasks[0].pins[1]|"\(.ac)|\(.text)"')"
checkeq "an AC delivered by several steps gives its pins to no task" 'false' "$(TJ $R1 '.tasks[2]|has("pins")')"
checkeq "…its pins stay on the AC, for the wave gate" '[{"id":"P-3.1","text":"the cli prints the sum of its two arguments"}]' "$(TJ $R1 '.acs[]|select(.ac=="AC-3")|.pins' | jq -c .)"
checkeq "…and T-4 gets only its own AC's pin" '["P-4.1"]' "$(TJ $R1 '.tasks[3].pins|map(.id)' | jq -c .)"
checkeq "a task without pins carries no pins field" 'false' "$(TJ $R1 '.tasks[1]|has("pins")')"
checkeq "a no-test line is kept on its AC with kind and reason" 'refactor|mul is moved, its behaviour does not change' "$(TJ $R1 '.acs[]|select(.ac=="AC-2")|"\(.no_test.kind)|\(.no_test.reason)"')"
W1=$(TJ $R1 '.warnings|join("\n")')
check "lint: a pin id that names no AC" 'pins: P-9.1 names AC-9, which is not in the AC trace table; ignored' "$W1"
check "lint: a duplicate pin id" 'pins: duplicate pin id P-1.1 (the first one is kept)' "$W1"
checkeq "…the first one is the one kept" 'add(2, 3) returns 5' "$(TJ $R1 '.tasks[0].pins[0].text')"
check "lint: a malformed pin id" 'is not a pin (ids look like P-<AC number>.<n>' "$W1"
check "lint: a pin without a behaviour" 'pins: P-1.3 states no behaviour; ignored' "$W1"
check "lint: a no-test line with an unknown kind" 'pins: AC-5: "no test:" needs a kind of refactor | absence | docs' "$W1"
check "lint: …so that AC, whose check runs tests, has neither pins nor a no-test line" 'AC-5: its check `sh tests/test_docs.sh` runs tests, but the AC has no pin and no "no test:" line' "$W1"
check "lint: a no-test line for an AC that is not in the table" '"AC-8: no test:" names an AC that is not in the AC trace table' "$W1"
check "lint: pins on an AC whose check runs no test" 'AC-4: it has pins, but its check `test -f src/wire.py` runs no test' "$W1"
checknot "an AC with a valid no-test line is not warned about" 'AC-2: its check' "$W1"
checknot "an AC with pins and a test check is not warned about" 'AC-1:' "$W1"
checknot "a plan with pins gets no no-pins warning" 'no pins:' "$W1"
checkeq "the test runner command is read and stored" 'sh {files}' "$(TJ $R1 .test_runner)"
check "…and shown by create" '"test_runner": "sh {files}"' "$OUT1"
check "create shows each task's pin ids" '"pins": [' "$(print -r -- "$OUT1" | jq '.tasks[0]')"
PV=$("$NODE" $PREVIEW $T/plans/pins.plan.md $R1 2>&1)
checkeq "preview_plan prints the pins per task" '["P-1.1 (AC-1): add(2, 3) returns 5","P-1.2 (AC-1): add rejects a string argument with a TypeError"]' "$(print -r -- "$PV" | jq -c '.tasks[0].pins')"
checkeq "…marks the task as red-first" 'true' "$(print -r -- "$PV" | jq -c '.tasks[0].red_first')"
checkeq "…lists the pins no task owns (an AC delivered by several steps)" '[{"ac":"AC-3","pins":["P-3.1: the cli prints the sum of its two arguments"]}]' "$(print -r -- "$PV" | jq -c '.merge_pins')"
checkeq "…and the unpinned ACs with their reason" '[{"ac":"AC-2","no_test":"refactor — mul is moved, its behaviour does not change"},{"ac":"AC-5","no_test":null}]' "$(print -r -- "$PV" | jq -c '.unpinned_acs')"
checkeq "…and the test runner" 'sh {files}' "$(print -r -- "$PV" | jq -r '.test_runner')"
rt close_impl_run "{\"run_id\":\"$RID1\",\"outcome\":\"aborted\"}" >/dev/null

R1B=$T/r1b; mkrepo $R1B
mkpinplan $T/plans/nopins.plan.md none
RID1B=$(create $R1B $T/plans/nopins.plan.md)
check "a plan without ## Pins is accepted" "i-" "$RID1B"
checkeq "…with exactly one pins warning" '1' "$(TJ $R1B '[.warnings[]|select(test("pin"))]|length')"
check "…saying tasks run without a red phase" 'no pins: tasks run without a red phase (the plan has no "## Pins" section)' "$(TJ $R1B '.warnings|join("\n")')"
checkeq "…no task has pins and no AC has pins or a no-test line" 'false false' "$(TJ $R1B '[(.tasks|any(has("pins"))), (.acs|any(has("pins") or has("no_test")))]|map(tostring)|join(" ")')"
checkeq "…and no test runner" 'null' "$(TJ $R1B .test_runner)"
rt close_impl_run "{\"run_id\":\"$RID1B\",\"outcome\":\"aborted\"}" >/dev/null
R1C=$T/r1c; mkrepo $R1C
mkpinplan $T/plans/emptypins.plan.md 'Pins will be added later.' '## Test runner

Use `sh run-one.sh` for one file, or `no-such-runner-xyz {files}`.'
RID1C=$(create $R1C $T/plans/emptypins.plan.md)
check "a ## Pins section without a pin still builds, with the no-pins warning" 'no pins: tasks run without a red phase (the "## Pins" section lists no pin)' "$(TJ $R1C '.warnings|join("\n")')"
check "a test runner whose program does not resolve is ignored with a warning" '"## Test runner": the program of `no-such-runner-xyz {files}` does not resolve' "$(TJ $R1C '.warnings|join("\n")')"
checkeq "…and not stored" 'null' "$(TJ $R1C .test_runner)"
rt close_impl_run "{\"run_id\":\"$RID1C\",\"outcome\":\"aborted\"}" >/dev/null
mkpinplan $T/plans/norunner.plan.md '' '## Test runner

Run the suite with `sh tests/all.sh`.'
OUTP=$("$NODE" $PREVIEW $T/plans/norunner.plan.md $R1C 2>&1)
check "a test runner without {files} is ignored with a warning" '"## Test runner" has no backticked command containing {files}' "$(print -r -- "$OUTP" | jq -r '.warnings|join("\n")')"

print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
