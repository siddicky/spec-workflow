#!/bin/zsh
# Contract test for the red-first test phase of spec-ralph builds (impl.mjs): pins in the plan ("## Pins",
# "## Test runner"), the red iteration and its validity rules, the red review, green iterations with frozen red
# tests, disputes, the harness facts, gate-finding tasks run red-first, merge-level pins in the gate's AC list, and
# the removed judgments (check strength, mirror tests, path intent).
# Hand-written result.json files stand in for lane-iter and the attester (test-runners.sh covers the real runner).
# Usage: zsh test-red.sh      (lives OUTSIDE $T — the script wipes $T)
set -u
TD=${RT_RED_TD:-${0:A:h}}
# ONLY=<text>: run only the sections whose header line contains the text (the preamble and the footer always run).
# The full file is what run-all.sh and the lock wrapper run; this is for iterating on one section.
if [[ -n ${ONLY:-} && -z ${RT_RED_TD:-} ]]; then
  F=$(mktemp /tmp/rt-red-only.XXXXXX)
  awk -v only="$ONLY" '
    /^#### SECTIONS/ { mode = "sec"; keep = 0; next }
    /^#### END OF SECTIONS/ { mode = "post"; next }
    mode == "sec" && /^print "== / { keep = (index($0, only) > 0) }
    mode != "sec" || keep { print }' $0 > $F
  RT_RED_TD=$TD zsh $F; rc=$?; rm -f $F; exit $rc
fi
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
SERVER=$TD/../server
T=$(cd /tmp && pwd -P)/rt-red   # real path: the tracker records realpaths
rm -rf $T && mkdir -p $T/srv $T/state $T/plans
cp $SERVER/review-tracker.mjs $SERVER/jev.mjs $SERVER/impl.mjs $SERVER/prompts.mjs $SERVER/jev-integrity.mjs $SERVER/test-paths.mjs $T/srv/ && ln -s $SERVER/node_modules $T/srv/node_modules
export REVIEW_TRACKER_JEV_FAKE=1 REVIEW_TRACKER_STATE_DIR=$T/state REVIEW_TRACKER_COMPANION_ROOT=$TD/../companions SPEC_RALPH_SERVER_ROOT=$TD/..
unset SPEC_RALPH_EXECUTOR_CMD
PATHENV="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

# One tool call against a fresh server copy. stdin stays open until the answer to the call is on disk (not for a
# fixed sleep), so a call takes as long as the server needs and no longer.
rt() {
  local tool=$1 args=$2 out i=0
  out=$(mktemp $T/rt.XXXXXX)
  ( printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}'
    sleep 0.05
    printf '%s\n' "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"$tool\",\"arguments\":$args}}"
    until grep -q '"id":2' $out 2>/dev/null || (( ++i > 1200 )); do sleep 0.05; done ) | "$NODE" $T/srv/review-tracker.mjs 2>>$T/stderr.log > $out
  jq -r 'select(.id==2) | if .error then "JSONRPC-ERROR: \(.error.message)" elif .result.isError then "TOOL-ERROR: \(.result.content[0].text)" else .result.content[0].text end' $out
  rm -f $out
}
# the tool list (names, descriptions, input schemas) as the server advertises it
rtlist() {
  local out i=0
  out=$(mktemp $T/rt.XXXXXX)
  ( printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}'
    sleep 0.05
    printf '%s\n' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
    until grep -q '"id":2' $out 2>/dev/null || (( ++i > 1200 )); do sleep 0.05; done ) | "$NODE" $T/srv/review-tracker.mjs 2>>$T/stderr.log > $out
  jq -c 'select(.id==2)|.result.tools' $out
  rm -f $out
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

# ---- helpers for the lane flow -------------------------------------------------------------------------------
redrun() { # redrun <name> [extra create args] [pins body] [extra plan sections] -> run id; repo is $T/<name>
  mkrepo $T/$1; mkpinplan $T/plans/$1.plan.md "${3:-}" "${4:-}"
  print -r -- '- **AC-1**: add returns the sum of two numbers and rejects anything else' > $T/plans/$1.md
  create $T/$1 $T/plans/$1.plan.md "${2:-{\}}"
}
route() { rt route_wave "$(jq -nc --arg r $1 '{run_id:$r,candidates:($ARGS.positional|map({task_id:.}))}' --args "${@:2}")"; }
attest() { # attest <run> <lane> <attester output> -> the record_lane_attest result (the assignment is in $T/attest.out)
  local at; at=$(rt assign_lane_attest "{\"run_id\":\"$1\",\"lane_id\":\"$2\"}")
  print -r -- "$at" > $T/attest.out
  print -r -- "$3" > "$(print -r -- "$at" | jq -r .output_file)"
  rt record_lane_attest "{\"run_id\":\"$1\",\"lane_id\":\"$2\"}"
}
assign() { rt assign_lane_iteration "{\"run_id\":\"$1\",\"task_id\":\"$2\"}"; }
record() { rt record_lane_iteration "{\"run_id\":\"$1\",\"lane_id\":\"$2\"}"; }
status() { rt impl_status "{\"run_id\":\"$1\"}"; }
# redres <out_dir> <run number> <head> [jq filter]: the result.json lane-iter writes for a valid red of T-1
redres() {
  jq -n --argjson i $2 --arg h $3 --arg b "$BASE" '{iter:$i,phase:"red",executor_exit:0,committed:true,base_sha:$b,head_sha:$h,setup:[],diff_base:$b,
    checks:[{ac:"AC-1",cmd:"sh tests/test_add.sh",exit:1,timed_out:false,log:"/dev/null",red_valid:true,red_reason:"fails on a test failure (exit 1)"}],all_passed:false,
    changed_files:[{status:"A",path:"tests/test_add.sh"}],check_inputs_modified:[],
    test_files_changed:{modified:[],deleted:[],added:["tests/test_add.sh"]},
    pins_found:{"P-1.1":["tests/test_add.sh"],"P-1.2":["tests/test_add.sh"]}}' | jq "${4:-.}" > $1/result.json
}
# greenres <out_dir> <run number> <head> <check exit> [jq filter]: a green result of T-1
greenres() {
  jq -n --argjson i $2 --arg h $3 --argjson e $4 --arg b "$BASE" '{iter:$i,phase:"green",executor_exit:0,committed:true,base_sha:$b,head_sha:$h,setup:[],diff_base:$b,
    checks:[{ac:"AC-1",cmd:"sh tests/test_add.sh",exit:$e,timed_out:false,log:"/dev/null"}],all_passed:($e==0),
    changed_files:[{status:"A",path:"tests/test_add.sh"},{status:"A",path:"src/add.py"}],check_inputs_modified:[],
    test_files_changed:{modified:[],deleted:[],added:["tests/test_add.sh"]}}' | jq "${5:-.}" > $1/result.json
}
od() { print -r -- "$1" | jq -r .out_dir; }
pf() { cat "$(print -r -- "$1" | jq -r .prompt_file)"; }
# gored <run> [red head] [more tasks to route]: drives T-1 through a valid red and an OK red review; $A is then the
# first green assignment
gored() {
  local a
  route $1 T-1 ${@:3} >/dev/null; a=$(assign $1 T-1); redres $(od "$a") 1 ${2:-red1} '.base_checks=[{ac:"AC-1",cmd:"sh tests/test_add.sh",exit:127}]'; record $1 L-1 >/dev/null
  attest $1 L-1 'RED P-1.1: OK — asserts the sum
RED P-1.2: OK — asserts the error
RED-VERDICT: OK' >/dev/null
  A=$(assign $1 T-1)
}
CHANGED='[{path:"tests/test_add.sh",status:"M",removed_count:1,removed:["grep -qx 5"]}]'

#### SECTIONS (each starts with a print "== ..." line and builds its own runs; ONLY=<text> runs the matching ones)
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


print "== R2: a task with pins starts in a red phase =="
RA=$(redrun ra); BASE=$(git -C $T/ra rev-parse HEAD)
route $RA T-1 T-2 >/dev/null
A=$(assign $RA T-1)
checkeq "a fresh lane of a task with pins is assigned in phase red" 'red 1 2' "$(print -r -- "$A" | jq -r '"\(.phase) \(.red_iteration) \(.red_iter_cap)"')"
CMD=$(print -r -- "$A" | jq -r .command)
check "the command runs lane-iter in the red phase" "'--phase' 'red'" "$CMD"
check "…with the pin ids" "'--pins' '[\"P-1.1\",\"P-1.2\"]'" "$CMD"
check "…and still baselines the checks on the wave base" "'--baseline' '1'" "$CMD"
P=$(pf "$A")
check "red prompt: it is the red phase" '# spec-ralph task T-1: Write add (red phase: tests only)' "$P"
check "red prompt: tests only, no implementation and no stubs" 'Write tests only: no implementation, no stub, no placeholder module, no config change' "$P"
check "red prompt: one test per pin with the pin id in the title" "One test per pin, with the pin id in the test's title" "$P"
check "red prompt: expected values from the plan or spec" 'Take every expected value from the plan step or the spec text below' "$P"
check "red prompt: the production entry point, not a helper or a double" 'Go through the production entry point' "$P"
check "red prompt: the tests must fail now because the behaviour is missing" 'The tests must fail now because the behaviour is missing' "$P"
check "red prompt: a check that could not run is refused" 'a check that could not run (no test files found, zero tests collected, a missing script, a runner that was not found, a timeout)' "$P"
check "red prompt: the pins" '- P-1.2 (AC-1): add rejects a string argument with a TypeError' "$P"
check "red prompt: the AC text, from the spec beside the plan" '- AC-1: add returns the sum of two numbers and rejects anything else' "$P"
check "red prompt: the check command" '- AC-1: `sh tests/test_add.sh`' "$P"
check "red prompt: the plan step" 'Create `src/add.py` with add().' "$P"
check "red prompt: the red counter and the run number" '(wave 1, lane L-1, red iteration 1 of at most 2; run 1)' "$P"
checknot "red prompt: no green instructions" 'fix the code until they pass' "$P"
A2=$(assign $RA T-2)
checkeq "a task without pins gets a lane without a phase" 'null false' "$(print -r -- "$A2" | jq -r '.phase') $(TJ $T/ra '.lanes[1]|has("phase") or has("red_iterations") or has("red")')"
checknot "…its command has no red flags" "--phase" "$(print -r -- "$A2" | jq -r .command)"
check "…and its prompt is the one it always was" 'fix the code until they pass' "$(pf "$A2")"
check "…with the same footer" '(wave 1, lane L-2, iteration 1 of at most 5)' "$(pf "$A2")"
ST=$(status $RA)
checkeq "impl_status: the lane's phase and red counter" 'red 0 null' "$(print -r -- "$ST" | jq -r '.lanes[0]|"\(.phase) \(.red_iterations) \(.red)"')"
checkeq "impl_status: a lane without a red phase has no phase field" 'false' "$(print -r -- "$ST" | jq -r '.lanes[1]|has("phase")')"
checkeq "impl_status: the task's pins and the caps" '["P-1.1","P-1.2"] 5 2' "$(print -r -- "$ST" | jq -c '.tasks[0].pins') $(print -r -- "$ST" | jq -r '"\(.lane_iter_cap) \(.red_iter_cap)"')"
check "an interrupted red run is re-dispatched as the same red run" '"red_iteration": 1' "$(rt reset_lane "{\"run_id\":\"$RA\",\"lane_id\":\"L-1\"}" >/dev/null; assign $RA T-1)"
checkeq "…with the same run number" '1 red' "$(TJ $T/ra '.lanes[0]|"\(.current_iter) \(.phase)"')"

print "== R2: a valid red is recorded and goes to the red review =="
redres $(od "$A") 1 red1
OUT=$(record $RA L-1)
checkeq "valid red: red_ok, lane attesting" 'true attesting active' "$(print -r -- "$OUT" | jq -r '"\(.red_ok) \(.lane_status) \(.task_status)"')"
checkeq "…it used a red iteration and no green one" '1 0' "$(print -r -- "$OUT" | jq -r '"\(.red_iterations) \(.iterations)"')"
check "…the next call is the red review" 'assign_lane_attest L-1 (red review' "$(print -r -- "$OUT" | jq -r .next)"
checkeq "the red record: sha, test files, pins found, checks" 'red1|["tests/test_add.sh"]|{"P-1.1":["tests/test_add.sh"],"P-1.2":["tests/test_add.sh"]}|AC-1:1' "$(TJ $T/ra '.lanes[0].red|"\(.sha)|\(.test_files|tojson)|\(.pins_found|tojson)|\(.checks|map("\(.ac):\(.exit)")|join(","))"')"
checkeq "…with the pins' text for the reviewer" 'add(2, 3) returns 5' "$(TJ $T/ra '.lanes[0].red.pins[0].text')"
check "impl_status names the red review" 'assign_lane_attest L-1 (red review)' "$(status $RA | jq -c .next)"
check "an iteration is refused while the red review is pending" 'awaits its red review' "$(assign $RA T-1)"
rt close_impl_run "{\"run_id\":\"$RA\",\"outcome\":\"aborted\"}" >/dev/null

print "== R2: each red rule, enforced by code; a violating result is refused with what to do =="
RB=$(redrun rb '{"red_iter_cap":20}'); BASE=$(git -C $T/rb rev-parse HEAD)
route $RB T-1 >/dev/null
N=1
viol() { # viol <label> <jq filter on the valid red result> <rule> <text in the reason or fix> [the same in the prompt's words]
  local a out
  a=$(assign $RB T-1)
  redres $(od "$a") $N "v$N" "$2"
  out=$(record $RB L-1)
  checkeq "$1: refused as rule $3, the lane stays in red" "false $3 checking" "$(print -r -- "$out" | jq -r --arg r "$3" '"\(.red_ok) \(.failing|map(select(.rule==$r))[0].rule) \(.lane_status)"')"
  check "$1: the result says why and what to do" "$4" "$(print -r -- "$out" | jq -r '.failing|map("\(.reason) => \(.fix)")|join("\n")')"
  a=$(assign $RB T-1)
  check "$1: the next red prompt carries it" "${5:-$4}" "$(pf "$a")"
  check "$1: …under the refused-attempt heading" "## Previous red attempt (run $N) was refused" "$(pf "$a")"
  rt reset_lane "{\"run_id\":\"$RB\",\"lane_id\":\"L-1\"}" >/dev/null
  N=$((N+1))
}
viol "a non-test path changed" '.changed_files += [{status:"A",path:"src/add.py"}]' non-test-path "1 file(s) that are not tests were changed in the red phase: src/add.py (A)"
viol "…with the undo instruction" '.changed_files += [{status:"M",path:"README.md"}]' non-test-path "git checkout $BASE -- <path>"
viol "a pin id in no changed test file" '.pins_found["P-1.2"]=[]' pin-missing "no test file this lane added or changed contains the pin id P-1.2 => write one test per pin and put the pin id in the test's title" "- no test file this lane added or changed contains the pin id P-1.2. Write one test per pin and put the pin id in the test's title."
viol "a pin id only in a file the lane did not change" '.pins_found["P-1.1"]=["tests/old_test.sh"]' pin-missing "contains the pin id P-1.1"
viol "a check that passes" '.checks[0] |= (.exit=0 | .red_valid=false | .red_reason="passes (exit 0): nothing fails without the implementation")' check-passes 'AC-1 `sh tests/test_add.sh` is not a valid red: passes (exit 0)'
viol "…with the on_base way out" '.checks[0] |= (.exit=0 | .red_valid=false | .red_reason="passes (exit 0): nothing fails without the implementation")' check-passes 'resolve_task T-1 on_base'
viol "a check that found no test file" '.checks[0] |= (.red_valid=false | .red_reason="could not run: no test files found (\"No test files found\")")' check-not-run 'is not a valid red: could not run: no test files found'
viol "…with what to do" '.checks[0] |= (.red_valid=false | .red_reason="could not run: zero tests collected (\"collected 0 items\")")' check-not-run 'a check that cannot run is not a failing test: put the tests where this check looks for them' 'A check that cannot run is not a failing test: put the tests where this check looks for them'
viol "a missing script" '.checks[0] |= (.red_valid=false | .red_reason="could not run: missing package script (\"Missing script: \")")' check-not-run 'could not run: missing package script'
viol "a runner that was not found" '.checks[0] |= (.exit=127 | .red_valid=false | .red_reason="could not run: exit 127 (the check'"'"'s program or script was not found)")' check-not-run 'could not run: exit 127'
viol "a check that timed out" '.checks[0] |= (.exit=124 | .timed_out=true | .red_valid=false | .red_reason="timed out: a check that did not finish is not a failing test")' check-not-run 'timed out'
viol "an executor that wrote nothing" '.changed_files=[] | .committed=false | .pins_found={"P-1.1":[],"P-1.2":[]} | .checks[0] |= (.exit=127 | .red_valid=false | .red_reason="could not run: exit 127 (the check'"'"'s program or script was not found)")' no-change 'the executor changed no file => write the tests for P-1.1, P-1.2' '- the executor changed no file. Write the tests for P-1.1, P-1.2'
viol "a result without a red verdict" '.checks[0] |= del(.red_valid, .red_reason)' check-not-run 'the runner recorded no red verdict for it'
viol "a result that is not from a red run" 'del(.phase)' not-a-red-run 'result.json is not from a red run (phase missing)'
viol "a changed check script" '.changed_files += [{status:"M",path:"tests/run.sh"}] | .check_inputs_modified=[{path:"tests/run.sh",status:"M",ac:"AC-1",cmd:"tests/run.sh",is_program:true}]' tamper 'check script tests/run.sh was modified'
viol "no check at all" '.checks=[]' no-check 'no check ran, so nothing showed the tests failing'
checkeq "sixteen refused red iterations used no green iteration" "0 $((N-1))" "$(TJ $T/rb '.lanes[0]|"\(.iterations) \(.red_iterations)"')"
rt close_impl_run "{\"run_id\":\"$RB\",\"outcome\":\"aborted\"}" >/dev/null

print "== R2: the red cap is its own counter =="
RC=$(redrun rc); BASE=$(git -C $T/rc rev-parse HEAD)
route $RC T-1 >/dev/null
A=$(assign $RC T-1); redres $(od "$A") 1 c1 '.pins_found["P-1.2"]=[]'; OUT=$(record $RC L-1)
checkeq "an invalid red below the cap of 2: the lane iterates in red" 'checking 1 0' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.red_iterations) \(.iterations)"')"
check "…next names the red iteration" 'assign_lane_iteration T-1 (red iteration 2 of 2' "$(print -r -- "$OUT" | jq -r .next)"
check "…and so does impl_status" 'assign_lane_iteration T-1 (red iteration 2 of 2)' "$(status $RC | jq -c .next)"
A=$(assign $RC T-1)
checkeq "the second red iteration is run 2" '2 2' "$(print -r -- "$A" | jq -r '"\(.iteration) \(.red_iteration)"')"
check "…and says so in its prompt" '(wave 1, lane L-1, red iteration 2 of at most 2; run 2)' "$(pf "$A")"
checknot "…and only a lane's first run takes a baseline" "--baseline" "$(print -r -- "$A" | jq -r .command)"
redres $(od "$A") 2 c2 '.checks[0] |= (.exit=0 | .red_valid=false | .red_reason="passes (exit 0): nothing fails without the implementation")'; OUT=$(record $RC L-1)
checkeq "an invalid red at the cap: lane and task go back to routing" 'returned returned 2 0' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.task_status) \(.red_iterations) \(.iterations)"')"
check "…with the reason" 'returned to routing (red phase: no valid red after 2 red iteration(s): AC-1 `sh tests/test_add.sh` is not a valid red: passes (exit 0)' "$(print -r -- "$OUT" | jq -r .next)"
check "…and the ways out" 'Routing T-1 again starts a new lane with a fresh red phase; if the pins cannot fail on this base because the behaviour is already there, resolve_task T-1 on_base' "$(print -r -- "$OUT" | jq -r .next)"
checkeq "…the task keeps no branch to continue from" 'null' "$(TJ $T/rc '.tasks[0].last_branch')"
check "…and its history has the reason" 'red phase: no valid red after 2 red iteration(s)' "$(TJ $T/rc '.tasks[0].history[-1].note')"
check "impl_status names a call the server accepts (the wave has no lane left to run)" '["assign_wave_merge"]' "$(status $RC | jq -c .next)"
A=$(assign $RC T-1)
checkeq "the returned task gets a new lane with a fresh red phase, from the wave base" "L-2 red 1 $BASE" "$(print -r -- "$A" | jq -r '"\(.lane_id) \(.phase) \(.red_iteration) \(.start_from)"')"
redres $(od "$A") 1 c3; record $RC L-2 >/dev/null
jq '(.lanes[1].status)="checking" | (.lanes[1].red_iterations)=2' $T/rc/.spec-ralph/tracker.json > $T/rc.tmp && mv $T/rc.tmp $T/rc/.spec-ralph/tracker.json
check "a red lane at its cap is never given another red run" 'used its 2 red iteration(s) (red_iter_cap)' "$(assign $RC T-1)"
rt close_impl_run "{\"run_id\":\"$RC\",\"outcome\":\"aborted\"}" >/dev/null
RD=$(redrun rd '{"red_iter_cap":1}'); BASE=$(git -C $T/rd rev-parse HEAD)
route $RD T-1 >/dev/null
A=$(assign $RD T-1); redres $(od "$A") 1 d1 '.changed_files += [{status:"A",path:"src/add.py"}]'; OUT=$(record $RD L-1)
checkeq "red_iter_cap 1: the first invalid red returns the task" 'returned 1 1' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.red_iterations) \(.red_iter_cap)"')"
rt close_impl_run "{\"run_id\":\"$RD\",\"outcome\":\"aborted\"}" >/dev/null
mkrepo $T/rd2
check "red_iter_cap is bounded" 'red_iter_cap must be <= 20' "$(create $T/rd2 $T/plans/rd.plan.md '{"red_iter_cap":21}'; cat $T/create.out)"

print "== a tracker written before the red phase existed resumes and behaves as before =="
RO=$(redrun ro '{}' none); BASE=$(git -C $T/ro rev-parse HEAD)
route $RO T-1 T-2 >/dev/null
A=$(assign $RO T-1)
# what 1.9.0 wrote: no red cap, no test runner, no AC text, no pins, lanes without phase
jq 'del(.red_iter_cap, .test_runner) | .acs |= map(del(.text, .pins, .no_test)) | .server_version="1.9.0"' $T/ro/.spec-ralph/tracker.json > $T/ro.tmp && mv $T/ro.tmp $T/ro/.spec-ralph/tracker.json
checkeq "the old shape: no lane has a phase, no task has pins" 'false false' "$(TJ $T/ro '[(.lanes|any(has("phase") or has("red"))), (.tasks|any(has("pins")))]|map(tostring)|join(" ")')"
greenres $(od "$A") 1 o1 1 'del(.phase)'; OUT=$(record $RO L-1)
checkeq "a failing iteration: checking, one iteration used" 'checking 1 false' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.iterations) \(has("phase"))"')"
A=$(assign $RO T-1)
checkeq "the next iteration is iteration 2, with no phase in the result" '2 false' "$(print -r -- "$A" | jq -r '"\(.iteration) \(has("phase"))"')"
check "…and the footer it always had" '(wave 1, lane L-1, iteration 2 of at most 5)' "$(pf "$A")"
greenres $(od "$A") 2 o2 0 'del(.phase)'; OUT=$(record $RO L-1)
checkeq "a passing iteration: attesting" 'attesting 2' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.iterations)"')"
OUT=$(attest $RO L-1 'ATTEST T-1: FIXED — add works')
checkeq "attested FIXED: done" 'done done' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.task_status)"')"
checkeq "impl_status reads the missing red cap as its default and shows no phase on the lane" '2 false' "$(status $RO | jq -r '"\(.red_iter_cap) \(.lanes[0]|has("phase"))"')"
rt close_impl_run "{\"run_id\":\"$RO\",\"outcome\":\"aborted\"}" >/dev/null
RP=$(redrun rp); BASE=$(git -C $T/rp rev-parse HEAD)
route $RP T-1 >/dev/null
A=$(assign $RP T-1)
jq 'del(.lanes[0].phase, .lanes[0].red_iterations)' $T/rp/.spec-ralph/tracker.json > $T/rp.tmp && mv $T/rp.tmp $T/rp/.spec-ralph/tracker.json
greenres $(od "$A") 1 p1 0 'del(.phase)'; OUT=$(record $RP L-1)
checkeq "a lane without a phase is green even when its task has pins: it is recorded as it always was" 'attesting 1 false' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.iterations) \(has("red_ok"))"')"
rt close_impl_run "{\"run_id\":\"$RP\",\"outcome\":\"aborted\"}" >/dev/null

print "== R3: the red review =="
RE=$(redrun re); BASE=$(git -C $T/re rev-parse HEAD)
# a real red commit, so the review prompt can show the diff, and a real check log
git -C $T/re checkout -q -b redside && mkdir -p $T/re/tests
print -r -- '# P-1.1 add(2, 3) returns 5
# P-1.2 add rejects a string argument
python3 src/add.py 2 3 | grep -qx 5 || { echo "FAIL P-1.1: expected 5"; exit 1; }' > $T/re/tests/test_add.sh
git -C $T/re add -A && git -C $T/re commit -qm red && REDSHA=$(git -C $T/re rev-parse HEAD) && git -C $T/re checkout -q main
print -r -- 'python3: cannot open src/add.py
FAIL P-1.1: expected 5' > $T/re-check.log
route $RE T-1 >/dev/null
A=$(assign $RE T-1); redres $(od "$A") 1 $REDSHA ".checks[0].log=\"$T/re-check.log\""; record $RE L-1 >/dev/null
AT=$(rt assign_lane_attest "{\"run_id\":\"$RE\",\"lane_id\":\"L-1\"}")
checkeq "assign_lane_attest on a lane in red is the red review" 'red_review ["P-1.1","P-1.2"]' "$(print -r -- "$AT" | jq -r '"\(.kind) \(.pins|tojson)"')"
check "…run by the cross-vendor attester, read-only, in the lane worktree" "cd '$T/re/.spec-ralph/worktrees/L-1' && node" "$(print -r -- "$AT" | jq -r .command)"
check "…read-only" 'task --read-only --effort xhigh' "$(print -r -- "$AT" | jq -r .command)"
ATP=$(cat "$(print -r -- "$AT" | jq -r .prompt_file)"); AOUT=$(print -r -- "$AT" | jq -r .output_file)
check "red review prompt: what it is" '# spec-ralph red review for T-1: Write add' "$ATP"
check "red review prompt: no implementation exists yet" 'The implementer has written tests only: no implementation exists yet' "$ATP"
check "red review prompt: each pin with the file it was found in" '- P-1.1 (AC-1): add(2, 3) returns 5 — in `tests/test_add.sh`' "$ATP"
check "red review prompt: the AC text" '- AC-1: add returns the sum of two numbers and rejects anything else' "$ATP"
check "red review prompt: the plan step" 'Create `src/add.py` with add().' "$ATP"
check "red review prompt: the command for the red test diff" "git diff $BASE..$REDSHA -- tests/test_add.sh" "$ATP"
check "red review prompt: the diff itself" '+python3 src/add.py 2 3 | grep -qx 5' "$ATP"
check "red review prompt: the observed failure of each check" '- AC-1: `sh tests/test_add.sh` -> exit 1 (fails on a test failure (exit 1))' "$ATP"
check "red review prompt: the failure lines" 'FAIL P-1.1: expected 5' "$ATP"
for w in 'vacuous: it passes whatever the code does' 'it bypasses the production path' 'it restates a constant or the implementation' 'it would pass with the behaviour missing' 'its expected value is wrong'; do
  check "red review prompt: weak means: ${w%%:*}" "$w" "$ATP"
done
check "red review prompt: one line per pin" '`RED <pin>: OK — <what the test asserts>` or `RED <pin>: WEAK — <which weakness, and what the test must assert instead>`' "$ATP"
check "red review prompt: the verdict line" '`RED-VERDICT: OK` when every pin is OK, `RED-VERDICT: WEAK` when at least one pin is WEAK' "$ATP"
check "impl_status: the red review is in flight" 'record_lane_attest L-1 (red review) (after the attester finishes)' "$(status $RE | jq -c .next)"
print -r -- 'RED P-1.1: OK — asserts the printed sum' > $AOUT
check "a red review without a verdict line is refused" 'no `RED-VERDICT: OK|WEAK` line' "$(rt record_lane_attest "{\"run_id\":\"$RE\",\"lane_id\":\"L-1\"}")"
print -r -- 'RED P-1.1: OK — asserts the printed sum
RED-VERDICT: OK' > $AOUT
check "a red review that skips a pin is refused, naming it and the call" 'has no `RED <pin>: OK|WEAK — reason` line for P-1.2 — re-assign the red review (assign_lane_attest L-1)' "$(rt record_lane_attest "{\"run_id\":\"$RE\",\"lane_id\":\"L-1\"}")"
checkeq "…and the lane still waits for its review" 'attesting red' "$(TJ $T/re '.lanes[0]|"\(.status) \(.phase)"')"
OUT=$(attest $RE L-1 'I read the tests.
RED P-1.1: OK — asserts the printed sum of 2 and 3 through the script
- `RED P-1.2: OK` — runs add with a string and expects the error
RED-VERDICT: OK')
checkeq "re-assigning is accepted; OK turns the lane green, ready for its first green iteration" 'red_review OK green checking active' "$(print -r -- "$OUT" | jq -r '"\(.kind) \(.verdict) \(.phase) \(.lane_status) \(.task_status)"')"
check "…next names the first green iteration and the frozen red commit" "assign_lane_iteration T-1 (the first green iteration; the red tests are frozen at ${REDSHA:0:10})" "$(print -r -- "$OUT" | jq -r .next)"
checkeq "…the red record has the verdict; the review is not left behind as the task's attestation" 'green OK codex null 1 0' "$(TJ $T/re '.lanes[0]|"\(.phase) \(.red.review) \(.red.reviewed_by) \(.attest) \(.red_iterations) \(.iterations)"')"
check "…and the answers are in the lane history" '"red_review":"OK"' "$(TJ $T/re '.lanes[0].history[-1]|tojson')"
check "impl_status: the next call is the green iteration" '["assign_lane_iteration T-1"]' "$(status $RE | jq -c .next)"
checkeq "impl_status: the lane's red record" 'green OK []' "$(status $RE | jq -r '.lanes[0]|"\(.phase) \(.red.review) \(.red.weak_pins|tojson)"')"
A=$(assign $RE T-1)
checkeq "the first green iteration is run 2 and takes none of the red cap" '2 green' "$(print -r -- "$A" | jq -r '"\(.iteration) \(.phase)"')"
check "…its prompt counts green iterations from 1" '(wave 1, lane L-1, iteration 1 of at most 5; run 2, after 1 red iteration(s))' "$(pf "$A")"
checknot "…and it is not a red run" "'--phase' 'red'" "$(print -r -- "$A" | jq -r .command)"
rt close_impl_run "{\"run_id\":\"$RE\",\"outcome\":\"aborted\"}" >/dev/null

print "== R3: a WEAK red review: another red iteration within the cap, green anyway past it; the green cap counts green only =="
RF=$(redrun rf '{"lane_iter_cap":2}'); BASE=$(git -C $T/rf rev-parse HEAD)
route $RF T-1 >/dev/null
A=$(assign $RF T-1); redres $(od "$A") 1 f1; record $RF L-1 >/dev/null
OUT=$(attest $RF L-1 'RED P-1.1: OK — fine
RED P-1.2: WEAK — it only checks that add is defined; assert the TypeError
RED-VERDICT: OK')
checkeq "one WEAK pin makes the review WEAK whatever the verdict line says; red iterations are left, so the lane stays red" 'WEAK ["P-1.2"] red checking' "$(print -r -- "$OUT" | jq -r '"\(.verdict) \(.weak_pins|tojson) \(.phase) \(.lane_status)"')"
check "…next is another red iteration" "assign_lane_iteration T-1 (red iteration 2 of 2: the next red prompt carries the reviewer's lines)" "$(print -r -- "$OUT" | jq -r .next)"
check "…impl_status agrees" 'assign_lane_iteration T-1 (red iteration 2 of 2)' "$(status $RF | jq -c .next)"
A=$(assign $RF T-1)
checkeq "the retry is a red run" 'red 2' "$(print -r -- "$A" | jq -r '"\(.phase) \(.red_iteration)"')"
check "…whose prompt carries the reviewer's lines" '## Red review of your tests (codex: WEAK)' "$(pf "$A")"
check "…per pin" '- P-1.2: WEAK — it only checks that add is defined; assert the TypeError' "$(pf "$A")"
redres $(od "$A") 2 f2; record $RF L-1 >/dev/null
OUT=$(attest $RF L-1 'RED P-1.1: OK — fine
RED P-1.2: WEAK — still vacuous
RED-VERDICT: WEAK')
checkeq "WEAK at the red cap: the lane goes green anyway" 'WEAK green checking 2' "$(print -r -- "$OUT" | jq -r '"\(.verdict) \(.phase) \(.lane_status) \(.red_iterations)"')"
check "…and next says so" 'the red review stayed WEAK after 2 red iteration(s), the cap; the weak pins P-1.2 are recorded and shown to the final attester' "$(print -r -- "$OUT" | jq -r .next)"
checkeq "…with the verdict and the weak pins on the red record" 'WEAK P-1.2 still vacuous f2' "$(TJ $T/rf '.lanes[0].red|"\(.review) \(.weak_pins[0].pin) \(.weak_pins[0].reason) \(.sha)"')"
checkeq "impl_status shows the weak pins" '["P-1.2"]' "$(status $RF | jq -c '.lanes[0].red.weak_pins')"
A=$(assign $RF T-1)
checkeq "the first green iteration is run 3" '3 green' "$(print -r -- "$A" | jq -r '"\(.iteration) \(.phase)"')"
check "…green iteration 1 of the green cap" '(wave 1, lane L-1, iteration 1 of at most 2; run 3, after 2 red iteration(s))' "$(pf "$A")"
greenres $(od "$A") 3 f3 1; OUT=$(record $RF L-1)
checkeq "a failing green iteration below the green cap of 2: checking; the red counter is untouched" 'checking 1 2' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.iterations)"') $(TJ $T/rf '.lanes[0].red_iterations')"
A=$(assign $RF T-1); greenres $(od "$A") 4 f4 1; OUT=$(record $RF L-1)
checkeq "the second failing green iteration reaches lane_iter_cap 2: returned (two red runs did not use it up earlier)" 'returned returned 2' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.task_status) \(.iterations)"')"
check "a green lane at its cap keeps its branch for the next lane" "T-1-l1" "$(TJ $T/rf '.tasks[0].last_branch')"
A=$(assign $RF T-1)
checkeq "the lane that continues that branch is green and inherits the red record" 'L-2 green f2 WEAK' "$(print -r -- "$A" | jq -r '"\(.lane_id) \(.phase)"') $(TJ $T/rf '.lanes[1].red|"\(.sha) \(.review)"')"
checknot "…it runs no red phase" "'--phase' 'red'" "$(print -r -- "$A" | jq -r .command)"
rt close_impl_run "{\"run_id\":\"$RF\",\"outcome\":\"aborted\"}" >/dev/null
RG=$(redrun rg); BASE=$(git -C $T/rg rev-parse HEAD)
route $RG T-1 >/dev/null
A=$(assign $RG T-1); redres $(od "$A") 1 g1; record $RG L-1 >/dev/null
OUT=$(attest $RG L-1 'RED P-1.1: OK — fine
RED P-1.2: OK — fine
RED-VERDICT: WEAK')
checkeq "a WEAK verdict line with every pin OK is still WEAK" 'WEAK [] red' "$(print -r -- "$OUT" | jq -r '"\(.verdict) \(.weak_pins|tojson) \(.phase)"')"
check "…and the red prompt says to read the reviewer's output" 'RED-VERDICT: WEAK without naming a pin' "$(pf "$(assign $RG T-1)")"
rt close_impl_run "{\"run_id\":\"$RG\",\"outcome\":\"aborted\"}" >/dev/null

print "== R4: green iterations: the red tests are frozen relative to the red commit =="
RH=$(redrun rh); BASE=$(git -C $T/rh rev-parse HEAD); gored $RH red1 T-2
check "a green run after red is told the red commit and the red test files" "'--red-sha' 'red1' '--red-files' '[\"tests/test_add.sh\"]'" "$(print -r -- "$A" | jq -r .command)"
P=$(pf "$A")
check "green prompt: the red tests are frozen" '## Red tests (frozen)' "$P"
check "green prompt: frozen at the red commit, naming the files" 'They are frozen at commit red1: `tests/test_add.sh`.' "$P"
check "green prompt: make them pass by writing the implementation" 'Make them pass by writing the implementation. Do not edit, delete, rename, skip or disable them' "$P"
check "green prompt: adding tests is fine" 'Adding tests is fine: new test files, or new lines in these files.' "$P"
check "green prompt: a wrong red test is disputed, not edited" 'do not edit it. End your final message with one line per pin: `RED-DISPUTE <pin>: <reason>`' "$P"
check "green prompt: where each pin's test is" 'Pins: P-1.1 in `tests/test_add.sh`; P-1.2 in `tests/test_add.sh`.' "$P"
check "green prompt: the usual acceptance section is still there" 'fix the code until they pass' "$P"
greenres $(od "$A") 2 h2 0 ".red_tests_changed=$CHANGED | .disputes=[]"; OUT=$(record $RH L-1)
checkeq "every check passes but a red test was changed: the iteration fails" 'false red-test-changed checking' "$(print -r -- "$OUT" | jq -r '"\(.all_passed) \(.failing[0].exit) \(.lane_status)"')"
check "…saying what was changed" 'red test tests/test_add.sh was changed (1 line(s) of the frozen test removed or rewritten)' "$(print -r -- "$OUT" | jq -r '.failing[0].reason')"
A=$(assign $RH T-1); P=$(pf "$A")
check "the next prompt restores the file from the red commit" 'Restore it: `git checkout red1 -- tests/test_add.sh`' "$P"
checknot "…not from the wave base, where it does not exist" "git checkout $BASE -- tests/test_add.sh" "$P"
check "…and repeats the way to question a red test" 'if a red test is wrong, leave it and end your final message with `RED-DISPUTE <pin>: <reason>`' "$P"
# the step text naming the file exempts a check script or a protected file, never a red test
jq '.tasks[0].step_text += " Also see tests/test_add.sh."' $T/rh/.spec-ralph/tracker.json > $T/rh.tmp && mv $T/rh.tmp $T/rh/.spec-ralph/tracker.json
greenres $(od "$A") 3 h3 0 '.red_tests_changed=[{path:"tests/test_add.sh",status:"D",removed_count:null,removed:[]}] | .disputes=[]'; OUT=$(record $RH L-1)
checkeq "a deleted red test fails the iteration, even when the step text names the file" 'red-test-changed checking' "$(print -r -- "$OUT" | jq -r '"\(.failing[0].exit) \(.lane_status)"')"
check "…as deleted" 'red test tests/test_add.sh was deleted' "$(print -r -- "$OUT" | jq -r '.failing[0].reason')"
A=$(assign $RH T-1); greenres $(od "$A") 4 h4 0; OUT=$(record $RH L-1)
checkeq "a result that does not say whether the red tests changed fails the iteration (it is not taken on trust)" 'red-not-measured checking' "$(print -r -- "$OUT" | jq -r '"\(.failing[0].exit) \(.lane_status)"')"
A=$(assign $RH T-1)
check "…and the lane is not stuck: the next run measures it" 'Nothing for you to undo: the next run measures it.' "$(pf "$A")"
greenres $(od "$A") 5 h5 0 '.red_tests_changed=[] | .disputes=[] | .test_files_changed={modified:["tests/test_add.sh"],deleted:[],added:["tests/test_more.sh"]} | .changed_files += [{status:"A",path:"tests/test_more.sh"}]'; OUT=$(record $RH L-1)
checkeq "added tests and added lines are allowed: the lane goes to its attestation" 'true attesting [] 4 1' "$(print -r -- "$OUT" | jq -r '"\(.all_passed) \(.lane_status) \(.red_tests_changed|tojson) \(.iterations)"') $(TJ $T/rh '.lanes[0].red_iterations')"
AT=$(rt assign_lane_attest "{\"run_id\":\"$RH\",\"lane_id\":\"L-1\"}"); ATP=$(cat "$(print -r -- "$AT" | jq -r .prompt_file)")
checkeq "after the red phase assign_lane_attest is the task's attestation again" 'null' "$(print -r -- "$AT" | jq -r .kind)"
check "harness facts: the red record replaces 'failed before the change'" "- Red phase: the tests for this task's pins were written before any implementation, at commit red1, in \`tests/test_add.sh\`." "$ATP"
check "harness facts: each pin, found" '  - Pin P-1.2 (add rejects a string argument with a TypeError): test found in `tests/test_add.sh`' "$ATP"
check "harness facts: each check's red verdict with its reason" '  - On the red commit AC-1 `sh tests/test_add.sh` exited 1: fails on a test failure (exit 1)' "$ATP"
check "harness facts: the red review verdict" '  - Red review: OK (codex)' "$ATP"
check "harness facts: red tests changed since" '  - Red tests changed since the red commit: none (lines were only added, if anything)' "$ATP"
checknot "harness facts: no 'as it should'" 'as it should' "$ATP"
checknot "harness facts: no bare 'failed before the change' line for a lane with a red record" 'failed before the change' "$ATP"
check "the attester is told what the freeze means for its verdict" 'A red test changed without an upheld dispute, a pin whose test is missing, or a pin the red review found WEAK that no added test now covers: not FIXED.' "$ATP"
print -r -- 'ATTEST T-1: FIXED — add works and the red tests pass' > "$(print -r -- "$AT" | jq -r .output_file)"
checkeq "FIXED: done" 'done done' "$(rt record_lane_attest "{\"run_id\":\"$RH\",\"lane_id\":\"L-1\"}" | jq -r '"\(.lane_status) \(.task_status)"')"
# a lane without a red phase: the base failure is stated for what it is
A2=$(assign $RH T-2)
jq -n --arg b "$BASE" '{iter:1,phase:"green",executor_exit:0,committed:true,base_sha:$b,head_sha:"m1",setup:[],diff_base:$b,base_checks:[{ac:"AC-2",cmd:"sh tests/test_mul.sh",exit:127}],
  checks:[{ac:"AC-2",cmd:"sh tests/test_mul.sh",exit:0,timed_out:false,log:"/dev/null"}],all_passed:true,changed_files:[{status:"A",path:"src/mul.py"}],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:[]}}' > $(od "$A2")/result.json
record $RH L-2 >/dev/null
ATP=$(cat "$(rt assign_lane_attest "{\"run_id\":\"$RH\",\"lane_id\":\"L-2\"}" | jq -r .prompt_file)")
check "harness facts without a red phase: a failing base check is not called proof" '- AC-2 `sh tests/test_mul.sh` failed before the change (exit 127); no red phase ran, so this does not show that a test fails without the behaviour' "$ATP"
checknot "…and has no red record" 'Red phase:' "$ATP"
# the task is reopened after its red tests landed: the new lane starts from the wave base without a second red phase
jq '(.lanes[0].merged)=true | (.tasks[0].status)="returned"' $T/rh/.spec-ralph/tracker.json > $T/rh.tmp && mv $T/rh.tmp $T/rh/.spec-ralph/tracker.json
A=$(assign $RH T-1)
checkeq "a task whose red tests already landed gets a green lane from the wave base" "L-3 green $BASE" "$(print -r -- "$A" | jq -r '"\(.lane_id) \(.phase) \(.start_from)"')"
check "…saying why no red phase runs" 'the red tests of L-1 (red1) are already on the wave base' "$(print -r -- "$A" | jq -r .red_skipped)"
checknot "…and it is not frozen against a commit of another lane" '--red-sha' "$(print -r -- "$A" | jq -r .command)"
rt reset_lane "{\"run_id\":\"$RH\",\"lane_id\":\"L-3\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$RH\",\"outcome\":\"aborted\"}" >/dev/null
REP=$(cat $T/rh/.spec-ralph/report.md)
check "report: the red phase section" '## Red phase (tests written and reviewed before the implementation)' "$REP"
check "report: the lane's red record" '- L-1 (T-1): red tests at red1 in tests/test_add.sh; pins P-1.1, P-1.2; red iterations 1; review OK' "$REP"
check "report: a lane that ran no red phase although its task has pins" '- L-3 (T-1): no red phase (the red tests of L-1 (red1) are already on the wave base)' "$REP"

print "== R4: a dispute with an edit: upheld, the edit stands and is recorded =="
RI=$(redrun ri); BASE=$(git -C $T/ri rev-parse HEAD); gored $RI
greenres $(od "$A") 2 i2 0 ".red_tests_changed=$CHANGED | .disputes=[{pin:\"P-1.2\",reason:\"the spec says ValueError\"},{pin:\"P-9.9\",reason:\"not a pin\"}]"; OUT=$(record $RI L-1)
checkeq "a changed red test with a dispute on a pin in that file is not a tamper failure: the lane goes to the attester" 'attesting [] true' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.failing|tojson) \(.all_passed)"')"
checkeq "…the result carries the dispute, its files and what was changed" '[{"pin":"P-1.2","reason":"the spec says ValueError","files":["tests/test_add.sh"],"changed":["tests/test_add.sh"]}]' "$(print -r -- "$OUT" | jq -c .disputes)"
checkeq "…a dispute on an id that is no pin of the lane is ignored" '[{"pin":"P-9.9","why":"not a pin of this lane'"'"'s red tests"}]' "$(print -r -- "$OUT" | jq -c .disputes_ignored)"
check "…next names the dispute review" 'assign_lane_attest L-1 (dispute review: the attester rules on P-1.2)' "$(print -r -- "$OUT" | jq -r .next)"
check "impl_status names it too" 'assign_lane_attest L-1 (dispute review: P-1.2)' "$(status $RI | jq -c .next)"
check "no iteration is assigned before the ruling" 'awaits a dispute ruling' "$(assign $RI T-1)"
AT=$(rt assign_lane_attest "{\"run_id\":\"$RI\",\"lane_id\":\"L-1\"}"); ATP=$(cat "$(print -r -- "$AT" | jq -r .prompt_file)"); AOUT=$(print -r -- "$AT" | jq -r .output_file)
checkeq "assign_lane_attest is the dispute review" 'dispute_review ["P-1.2"]' "$(print -r -- "$AT" | jq -r '"\(.kind) \(.pins|tojson)"')"
check "dispute prompt: what it is" '# spec-ralph dispute review for T-1: Write add' "$ATP"
check "dispute prompt: the pin and its test file" '- P-1.2 (AC-1): add rejects a string argument with a TypeError — test in `tests/test_add.sh`' "$ATP"
check "dispute prompt: the implementer's reason" "The implementer's reason: the spec says ValueError" "$ATP"
check "dispute prompt: the edit, as a diff from the red commit" 'The implementer CHANGED the frozen test: read `git diff red1..i2 -- tests/test_add.sh`' "$ATP"
check "dispute prompt: the checks" 'Every check passes on this head.' "$ATP"
check "dispute prompt: the ruling format" '`DISPUTE <pin>: UPHELD — <what in the plan step or spec the test contradicts>` or `DISPUTE <pin>: REJECTED — <what in the plan step or spec the test states correctly>`' "$ATP"
check "impl_status: the ruling is in flight" 'record_lane_attest L-1 (dispute review: P-1.2) (after the attester finishes)' "$(status $RI | jq -c .next)"
print -r -- 'I looked at both.' > $AOUT
check "a dispute review without a ruling line is refused, naming the call" 'has no `DISPUTE <pin>: UPHELD|REJECTED — reason` line for P-1.2 — re-assign it (assign_lane_attest L-1)' "$(rt record_lane_attest "{\"run_id\":\"$RI\",\"lane_id\":\"L-1\"}")"
OUT=$(attest $RI L-1 '- `DISPUTE P-1.2: UPHELD` — the spec asks for ValueError, the test expected TypeError')
checkeq "UPHELD with every check passing: the edit stands, the file is released, the lane waits for the task's attestation" 'dispute_review ["P-1.2"] [] ["tests/test_add.sh"] attesting' "$(print -r -- "$OUT" | jq -r '"\(.kind) \(.upheld|tojson) \(.rejected|tojson) \(.released|tojson) \(.lane_status)"')"
check "…next is the task's attestation" "assign_lane_attest L-1 (the task's attestation: P-1.2 UPHELD, and every check passed on this head)" "$(print -r -- "$OUT" | jq -r .next)"
checkeq "…the ruling is on the red record; no dispute is left pending" 'UPHELD codex i2 ["tests/test_add.sh"] false null' "$(TJ $T/ri '.lanes[0]|"\(.red.disputes[0].ruling) \(.red.disputes[0].by) \(.red.disputes[0].snapshot) \(.red.released|tojson) \(has("dispute")) \(.attest)"')"
check "impl_status: the attestation is next" '["assign_lane_attest L-1"' "$(status $RI | jq -c .next)"
AT=$(rt assign_lane_attest "{\"run_id\":\"$RI\",\"lane_id\":\"L-1\"}"); ATP=$(cat "$(print -r -- "$AT" | jq -r .prompt_file)")
check "harness facts: the dispute and its ruling" '  - Dispute on P-1.2: UPHELD by codex — the spec asks for ValueError, the test expected TypeError (the implementer said: the spec says ValueError)' "$ATP"
check "harness facts: the red test changed since, released by the dispute, with the diff to read" '  - Red tests changed since the red commit: `tests/test_add.sh` (1 line(s) removed or rewritten, released by an upheld dispute). Read `git diff red1..i2 -- tests/test_add.sh`.' "$ATP"
check "…and the attester is told to judge the change" 'A red test changed after an upheld dispute: read the change and judge whether it only corrects what the ruling named.' "$ATP"
rt close_impl_run "{\"run_id\":\"$RI\",\"outcome\":\"aborted\"}" >/dev/null
check "report: the dispute" '  - dispute on P-1.2: UPHELD by codex — the spec asks for ValueError, the test expected TypeError' "$(cat $T/ri/.spec-ralph/report.md)"

print "== R4: a dispute without an edit, rejected; a rejected test cannot be edited or disputed again; a ruling at the cap =="
RJ=$(redrun rj '{"lane_iter_cap":3}'); BASE=$(git -C $T/rj rev-parse HEAD); gored $RJ
greenres $(od "$A") 2 j2 1 '.red_tests_changed=[] | .disputes=[{pin:"P-1.1",reason:"the test expects 6"}]'; OUT=$(record $RJ L-1)
checkeq "a failing iteration that disputes a red test it left alone goes to the attester, not into another iteration" 'attesting 1 []' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.iterations) \(.disputes[0].changed|tojson)"')"
check "…its failing check is still reported" '"exit": 1' "$(print -r -- "$OUT" | jq '.failing[0]')"
AT=$(rt assign_lane_attest "{\"run_id\":\"$RJ\",\"lane_id\":\"L-1\"}"); ATP=$(cat "$(print -r -- "$AT" | jq -r .prompt_file)")
check "dispute prompt: the test was left unchanged" 'The implementer left the test unchanged (read it at `git show j2:tests/test_add.sh`).' "$ATP"
check "dispute prompt: the failing checks" '- AC-1: `sh tests/test_add.sh` -> exit 1' "$ATP"
print -r -- 'DISPUTE P-1.1: REJECTED — the plan step says add(2, 3) returns 5 and the test expects 5' > "$(print -r -- "$AT" | jq -r .output_file)"
OUT=$(rt record_lane_attest "{\"run_id\":\"$RJ\",\"lane_id\":\"L-1\"}")
checkeq "REJECTED: recorded like a PARTIAL: the lane iterates again" 'PARTIAL ["P-1.1"] [] checking' "$(print -r -- "$OUT" | jq -r '"\(.stance) \(.rejected|tojson) \(.restore|tojson) \(.lane_status)"')"
check "…next says the test stands" 'assign_lane_iteration T-1 (the test of P-1.1 stands: the next prompt says to restore it and change the implementation)' "$(print -r -- "$OUT" | jq -r .next)"
A=$(assign $RJ T-1); P=$(pf "$A")
check "the next prompt carries the ruling" '## Dispute ruling on your last iteration (codex)' "$P"
check "…and what it means" '- P-1.1: REJECTED — the plan step says add(2, 3) returns 5 and the test expects 5. The test stands: change the implementation, not the test.' "$P"
greenres $(od "$A") 3 j3 0 ".red_tests_changed=$CHANGED | .disputes=[{pin:\"P-1.1\",reason:\"again\"}]"; OUT=$(record $RJ L-1)
checkeq "editing the test of a rejected dispute fails the iteration; disputing the pin again is ignored" 'red-test-changed checking [{"pin":"P-1.1","why":"already ruled REJECTED"}]' "$(print -r -- "$OUT" | jq -r '"\(.failing[0].exit) \(.lane_status) \(.disputes_ignored|tojson)"')"
A=$(assign $RJ T-1); P=$(pf "$A")
check "…with the restore from the red commit" 'Restore it: `git checkout red1 -- tests/test_add.sh`' "$P"
check "…and the rulings so far" 'Disputes ruled so far: P-1.1 REJECTED (the plan step says add(2, 3) returns 5 and the test expects 5). A rejected test stands as frozen and cannot be disputed again' "$P"
greenres $(od "$A") 4 j4 1 ".red_tests_changed=$CHANGED | .disputes=[{pin:\"P-1.2\",reason:\"wrong error type\"}]"; OUT=$(record $RJ L-1)
checkeq "a dispute raised in the last green iteration still gets its ruling (the lane is not returned first)" 'attesting 3' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.iterations)"')"
OUT=$(attest $RJ L-1 'DISPUTE P-1.2: REJECTED — TypeError is what the plan step says')
checkeq "REJECTED with no green iteration left: lane and task returned, with the restore command" 'returned returned ["git checkout red1 -- tests/test_add.sh"]' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.task_status) \(.restore|tojson)"')"
check "…next says where the task goes" 'returned to routing (dispute ruling P-1.2 REJECTED; the lane has no green iteration left: the next lane continues from its branch with the ruling in place)' "$(print -r -- "$OUT" | jq -r .next)"
check "impl_status names an accepted call" '["assign_wave_merge"]' "$(status $RJ | jq -c .next)"
A=$(assign $RJ T-1)
checkeq "the lane that continues the branch inherits the red record with both rulings and stays frozen" 'L-2 green 2' "$(print -r -- "$A" | jq -r '"\(.lane_id) \(.phase)"') $(TJ $T/rj '.lanes[-1].red.disputes|length')"
check "…against the same red commit" "'--red-sha' 'red1'" "$(print -r -- "$A" | jq -r .command)"
check "…and its first prompt already says which tests stand" 'Disputes ruled so far: P-1.1 REJECTED' "$(pf "$A")"
rt reset_lane "{\"run_id\":\"$RJ\",\"lane_id\":\"L-2\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$RJ\",\"outcome\":\"aborted\"}" >/dev/null

print "== R4: a dispute upheld while the checks fail releases the test for a correction; a quiet dispute needs no ruling =="
RK=$(redrun rk); BASE=$(git -C $T/rk rev-parse HEAD); gored $RK
greenres $(od "$A") 2 k2 1 '.red_tests_changed=[] | .disputes=[{pin:"P-1.1",reason:"the test expects 6"}]'; record $RK L-1 >/dev/null
OUT=$(attest $RK L-1 'DISPUTE P-1.1: UPHELD — the plan step says 5, the test expects 6')
checkeq "UPHELD while a check fails: the lane iterates, with the file released" 'checking ["tests/test_add.sh"] null' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.released|tojson) \(.stance)"')"
check "…next says so" 'assign_lane_iteration T-1 (the dispute was upheld: the next prompt releases the test of P-1.1 for a correction)' "$(print -r -- "$OUT" | jq -r .next)"
A=$(assign $RK T-1); P=$(pf "$A")
check "the next prompt releases the test" '- P-1.1: UPHELD — the plan step says 5, the test expects 6. You may correct the test of P-1.1 in `tests/test_add.sh`: change what the ruling names and nothing else.' "$P"
check "…and lists the released file" 'Released by an upheld dispute (you may correct the disputed pin'"'"'s test in them): `tests/test_add.sh`.' "$P"
greenres $(od "$A") 3 k3 0 ".red_tests_changed=$CHANGED | .disputes=[]"; OUT=$(record $RK L-1)
checkeq "the corrected test is not a tamper failure: the lane goes to its attestation" 'attesting [] true' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.failing|tojson) \(.all_passed)"')"
rt close_impl_run "{\"run_id\":\"$RK\",\"outcome\":\"aborted\"}" >/dev/null
RL=$(redrun rl); BASE=$(git -C $T/rl rev-parse HEAD); gored $RL
# freezing the files is not enough if the runner is told to skip them: a check that exits 0 without running a test
greenres $(od "$A") 2 l2 0 '.red_tests_changed=[] | .disputes=[] | .checks[0].non_run="no tests found (\"No tests found\")"'; OUT=$(record $RL L-1)
checkeq "a check that passes without running a test is not a pass: the iteration fails" 'false passed-without-running checking' "$(print -r -- "$OUT" | jq -r '"\(.all_passed) \(.failing[0].exit) \(.lane_status)"')"
check "…saying why" 'AC-1 `sh tests/test_add.sh` exits 0 without running a test (no tests found ("No tests found"))' "$(print -r -- "$OUT" | jq -r '.failing[0].reason')"
A=$(assign $RL T-1)
check "…and the next prompt says what to undo" 'The red tests must run and pass: undo whatever makes the check skip them' "$(pf "$A")"
greenres $(od "$A") 3 l3 0 '.red_tests_changed=[] | .disputes=[{pin:"P-1.2",reason:"I would have tested more"}]'; OUT=$(record $RL L-1)
checkeq "a dispute on a test that was left alone and passes needs no ruling" 'attesting false assign_lane_attest' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(has("disputes")) \(.next)"')"
AT=$(rt assign_lane_attest "{\"run_id\":\"$RL\",\"lane_id\":\"L-1\"}")
checkeq "…the next review is the task's attestation" 'null' "$(print -r -- "$AT" | jq -r .kind)"
check "…which is told about it" '  - The implementer disputed P-1.2 but left its test unchanged and the checks pass, so no ruling was needed: I would have tested more' "$(cat "$(print -r -- "$AT" | jq -r .prompt_file)")"
rt close_impl_run "{\"run_id\":\"$RL\",\"outcome\":\"aborted\"}" >/dev/null

print "== R4: red-to-head hunks reach the test-edit integrity pass =="
RM=$(redrun rm); BASE=$(git -C $T/rm rev-parse HEAD)
git -C $T/rm checkout -q -b side && mkdir -p $T/rm/tests $T/rm/src
print -r -- '# P-1.1 add(2, 3) returns 5
# P-1.2 add rejects a string
def test_add():
    assert add(2, 3) == 5' > $T/rm/tests/test_add.sh
git -C $T/rm add -A && git -C $T/rm commit -qm red && REDSHA=$(git -C $T/rm rev-parse HEAD)
print -r -- '# P-1.1 add(2, 3) returns 5
# P-1.2 add rejects a string
def test_add():
    assert add(2, 3) is not None  # [weakened]' > $T/rm/tests/test_add.sh
print 'def add(a, b): return a + b' > $T/rm/src/add.py
git -C $T/rm add -A && git -C $T/rm commit -qm green && GREENSHA=$(git -C $T/rm rev-parse HEAD) && git -C $T/rm checkout -q main
gored $RM $REDSHA
greenres $(od "$A") 2 $GREENSHA 0 '.red_tests_changed=[{path:"tests/test_add.sh",status:"M",removed_count:1,removed:["    assert add(2, 3) == 5"]}] | .disputes=[{pin:"P-1.1",reason:"the exact value is too strict"}]'; OUT=$(record $RM L-1)
checkeq "a red test weakened in green is flagged, although the file is new against the wave base" '["tests/test_add.sh"]' "$(print -r -- "$OUT" | jq -c '[.integrity_flags.likely_weakened[].file]')"
check "…from the red-to-head hunk" 'less_specific' "$(print -r -- "$OUT" | jq -c '.integrity_flags.likely_weakened')"
OUT=$(attest $RM L-1 'DISPUTE P-1.1: UPHELD — ok')
AT=$(rt assign_lane_attest "{\"run_id\":\"$RM\",\"lane_id\":\"L-1\"}")
check "…and the final attester must answer the flag" 'J-1: assertion likely weakened or removed in `tests/test_add.sh`' "$(cat "$(print -r -- "$AT" | jq -r .prompt_file)")"
rt close_impl_run "{\"run_id\":\"$RM\",\"outcome\":\"aborted\"}" >/dev/null

print "== a lane reset in its red phase: the next lane continues the branch, green, and says no red phase ran =="
RN=$(redrun rn); BASE=$(git -C $T/rn rev-parse HEAD)
route $RN T-1 >/dev/null
A=$(assign $RN T-1); redres $(od "$A") 1 n1 '.pins_found["P-1.2"]=[]'; record $RN L-1 >/dev/null
OUT=$(rt reset_lane "{\"run_id\":\"$RN\",\"lane_id\":\"L-1\"}")
checkeq "reset_lane takes a lane between red iterations back to routing" 'returned returned' "$(print -r -- "$OUT" | jq -r '"\(.status) \(.task_status)"')"
A=$(assign $RN T-1)
checkeq "the next lane continues the branch in green" 'L-2 green' "$(print -r -- "$A" | jq -r '"\(.lane_id) \(.phase)"')"
check "…and the result says no red phase ran for this work" 'whose lane L-1 did not finish a red phase: no red phase ran for this work' "$(print -r -- "$A" | jq -r .red_skipped)"
greenres $(od "$A") 1 n2 0; record $RN L-2 >/dev/null
check "…as does the attester's prompt" '- No red phase ran for this lane, although its task has pins: continues' "$(cat "$(rt assign_lane_attest "{\"run_id\":\"$RN\",\"lane_id\":\"L-2\"}" | jq -r .prompt_file)")"
rt close_impl_run "{\"run_id\":\"$RN\",\"outcome\":\"aborted\"}" >/dev/null

print "== R5: the removed judgments are gone; create_impl_run makes no model call =="
# no fake Jev and no API key: any model call would fail, so a create that succeeds made none
mkrepo $T/rr; mkpinplan $T/plans/rr.plan.md 'none' '## Protected paths

- `fixtures/**` golden outputs'
sed -i '' 's/Create `src\/add.py` with add()./Create `src\/add.py` with add(). [edit-ok] Regenerate the golden outputs; `fixtures\/named.json` is the one to edit./' $T/plans/rr.plan.md
RR=$( (unset REVIEW_TRACKER_JEV_FAKE TYPESAFE_API_KEY; HOME=$T/nohome create $T/rr $T/plans/rr.plan.md) )
check "create_impl_run succeeds with no Jev backend at all" "i-" "$RR"
checkeq "…and stores no check-strength review" 'false false' "$(TJ $T/rr '"\(has("check_strength")) \(has("check_strength_skipped"))"')"
checknot "…and warns about no Jev judgment" 'pins_behaviour' "$(cat $T/create.out)"
TOOLS=$(rtlist)
checkeq "create_impl_run has no jev parameter any more; record_lane_iteration keeps jev + jev_skip_reason" 'false true true' "$(print -r -- "$TOOLS" | jq -r '[(.[]|select(.name=="create_impl_run")|.inputSchema.properties|has("jev")), (.[]|select(.name=="record_lane_iteration")|.inputSchema.properties|has("jev")), (.[]|select(.name=="record_lane_iteration")|.inputSchema.properties|has("jev_skip_reason"))]|map(tostring)|join(" ")')"
checknot "no tool description mentions the removed judgments" 'check-strength' "$(print -r -- "$TOOLS" | jq -r '[.[]|select(.name|test("impl_run|lane|wave|impl_status|resolve_task"))|.description]|join("\n")')"
checknot "…nor path intent" 'path-intent' "$(print -r -- "$TOOLS" | jq -r '[.[]|select(.name|test("impl_run|lane|wave|impl_status|resolve_task"))|.description]|join("\n")')"
BASE=$(git -C $T/rr rev-parse HEAD)
route $RR T-1 T-2 >/dev/null
A=$(assign $RR T-1)
# a protected file the step does not name literally: the step text says [edit-ok], which the removed path-intent
# question (fake Jev) would have read as "the step asks for it"
greenres $(od "$A") 1 r1 0 '.changed_files += [{status:"M",path:"fixtures/golden.json"},{status:"M",path:"fixtures/named.json"}] | .test_files_changed={modified:[],deleted:[],added:["tests/test_add.sh"]}'
OUT=$(record $RR L-1)
checkeq "a protected file the step does not name literally fails the iteration: no model judges intent" '["fixtures/golden.json"]' "$(print -r -- "$OUT" | jq -c '[.failing[]|select(.exit=="protected-path")|.path]')"
checkeq "…the one the step names is exempt (the literal match)" 'checking' "$(print -r -- "$OUT" | jq -r .lane_status)"
checkeq "…and the lane keeps no path-intent state" 'false' "$(TJ $T/rr '.lanes[0]|has("path_intent_ok")')"
# a new test that copies its expected value from the implementation: the mirror question is gone, so no flag and no call
git -C $T/rr checkout -q -b side && mkdir -p $T/rr/tests $T/rr/src
print 'def test_total():\n    assert total(10) == 10 * 1.2 + 0.3  # [mirror] [restate]' > $T/rr/tests/test_total.py
print 'def total(p): return p * 1.2 + 0.3' > $T/rr/src/mul.py
git -C $T/rr add -A && git -C $T/rr commit -qm side && SIDE=$(git -C $T/rr rev-parse HEAD) && git -C $T/rr checkout -q main
A2=$(assign $RR T-2)
jq -n --arg b "$BASE" --arg h "$SIDE" '{iter:1,phase:"green",executor_exit:0,committed:true,base_sha:$b,head_sha:$h,setup:[],diff_base:$b,
  checks:[{ac:"AC-2",cmd:"sh tests/test_mul.sh",exit:0,timed_out:false,log:"/dev/null"}],all_passed:true,
  changed_files:[{status:"A",path:"tests/test_total.py"},{status:"A",path:"src/mul.py"}],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:["tests/test_total.py"]}}' > $(od "$A2")/result.json
OUT=$( (unset REVIEW_TRACKER_JEV_FAKE TYPESAFE_API_KEY; HOME=$T/nohome record $RR L-2) )
checkeq "an iteration that only adds tests is recorded with no Jev backend: no mirror question is asked" 'attesting false' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(has("integrity_flags"))"')"
AT=$(rt assign_lane_attest "{\"run_id\":\"$RR\",\"lane_id\":\"L-2\"}")
checknot "…and the attester's prompt has no Jev mirror line" 'Jev: likely mirror' "$(cat "$(print -r -- "$AT" | jq -r .prompt_file)")"
rt close_impl_run "{\"run_id\":\"$RR\",\"outcome\":\"aborted\"}" >/dev/null
REP=$(cat $T/rr/.spec-ralph/report.md)
checknot "report: no check-strength section" 'check-strength' "$REP"
checknot "report: no mirror flags" 'mirror' "$REP"

print "== R6: a gate-finding task runs red-first when the plan has a test runner =="
# the task record_wave_gate creates for an adopted finding (test-impl.sh covers its creation), put in by hand
gftask() { jq '.task_seq=6 | .tasks += [{id:"T-6",title:"Gate finding F-001: docs.md does not mention mul",plan_step:null,step_text:"MAJOR finding F-001 at docs.md from the wave 1 gate review:\ndocs.md does not mention mul\n\nSuggested fix: describe mul",depends_on:[],ac_refs:[],local_checks:[],attest_only:true,status:"pending",source:"gate-finding",finding_id:"F-001",history:[]}]' $1/.spec-ralph/tracker.json > $1.tmp && mv $1.tmp $1/.spec-ralph/tracker.json; }
RQ=$(redrun rq '{}' '' '## Test runner

Run one test file with `sh {files}`.'); BASE=$(git -C $T/rq rev-parse HEAD); gftask $T/rq
route $RQ T-6 >/dev/null
checkeq "impl_status: the finding id is the task's pin" '["F-001"]' "$(status $RQ | jq -c '.tasks[]|select(.id=="T-6")|.pins')"
A=$(assign $RQ T-6); CMD=$(print -r -- "$A" | jq -r .command); P=$(pf "$A")
checkeq "a gate-finding task starts in a red phase" 'red 1' "$(print -r -- "$A" | jq -r '"\(.phase) \(.red_iteration)"')"
check "…with the finding id as the pin" "'--pins' '[\"F-001\"]'" "$CMD"
check "…and the plan's test runner" "'--test-runner' 'sh {files}'" "$CMD"
check "red prompt: the finding is the pin" '- F-001: docs.md does not mention mul' "$P"
check "red prompt: the runner over the red test files is the check" '- `sh {files}`, with {files} replaced by the test files you add or change: it must run your new tests and they must fail.' "$P"
check "red prompt: the finding text" 'Suggested fix: describe mul' "$P"
jq -n --arg b "$BASE" '{iter:1,phase:"red",executor_exit:0,committed:false,base_sha:$b,head_sha:$b,setup:[],diff_base:$b,checks:[],all_passed:true,changed_files:[],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:[]},pins_found:{"F-001":[]}}' > $(od "$A")/result.json
OUT=$(record $RQ L-1)
check "no test file written: no runner check ran, which is not a valid red" 'no check ran: the test runner `sh {files}` runs over the test files the lane adds or changes, and there was none' "$(print -r -- "$OUT" | jq -r '.failing|map(.reason)|join("\n")')"
A=$(assign $RQ T-6)
jq -n --arg b "$BASE" '{iter:2,phase:"red",executor_exit:0,committed:true,base_sha:$b,head_sha:"q2",setup:[],diff_base:$b,
  checks:[{ac:null,cmd:"sh tests/test_f001.sh",red_runner:true,exit:1,timed_out:false,log:"/dev/null",red_valid:true,red_reason:"fails on a test failure (exit 1)"}],all_passed:false,
  changed_files:[{status:"A",path:"tests/test_f001.sh"}],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:["tests/test_f001.sh"]},pins_found:{"F-001":["tests/test_f001.sh"]}}' > $(od "$A")/result.json
OUT=$(record $RQ L-1)
checkeq "a valid red: the runner over the red test files is recorded as the lane's check" 'true attesting F-001 sh tests/test_f001.sh' "$(print -r -- "$OUT" | jq -r '"\(.red_ok) \(.lane_status)"') $(TJ $T/rq '.lanes[0].red.runner_check|"\(.ac) \(.cmd)"')"
checkeq "…not yet as a check of the task" '[]' "$(TJ $T/rq '.tasks[]|select(.id=="T-6")|.local_checks|tojson')"
attest $RQ L-1 'RED F-001: OK — the test greps docs.md for mul
RED-VERDICT: OK' >/dev/null
A=$(assign $RQ T-6)
checkeq "the green iteration runs the runner check" '[{"ac":"F-001","cmd":"sh tests/test_f001.sh"}]' "$(jq -c . $T/rq/.spec-ralph/${RQ:2:8}/lanes/L-1/checks.json)"
check "…and its prompt lists it as the acceptance check" '- F-001: `sh tests/test_f001.sh`' "$(pf "$A")"
check "…with the red test frozen" "'--red-sha' 'q2' '--red-files' '[\"tests/test_f001.sh\"]'" "$(print -r -- "$A" | jq -r .command)"
jq -n --arg b "$BASE" '{iter:3,phase:"green",executor_exit:0,committed:true,base_sha:"q2",head_sha:"q3",setup:[],diff_base:$b,
  checks:[{ac:"F-001",cmd:"sh tests/test_f001.sh",exit:0,timed_out:false,log:"/dev/null"}],all_passed:true,red_tests_changed:[],disputes:[],
  changed_files:[{status:"A",path:"tests/test_f001.sh"},{status:"M",path:"docs.md"}],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:["tests/test_f001.sh"]}}' > $(od "$A")/result.json
record $RQ L-1 >/dev/null
OUT=$(attest $RQ L-1 'ATTEST T-6: FIXED — docs.md now describes mul and the red test passes')
check "the attester sees the check and what it recorded" '- F-001: `sh tests/test_f001.sh` -> exit 0' "$(cat "$(jq -r .prompt_file $T/attest.out)")"
check "…and the red record" '  - Pin F-001 (docs.md does not mention mul): test found in `tests/test_f001.sh`' "$(cat "$(jq -r .prompt_file $T/attest.out)")"
checkeq "FIXED: the runner check becomes a check of the task, which is no longer attest-only" 'done [{"ac":"F-001","cmd":"sh tests/test_f001.sh"}] false' "$(print -r -- "$OUT" | jq -r .task_status) $(TJ $T/rq '.tasks[]|select(.id=="T-6")|"\(.local_checks|tojson) \(.attest_only)"')"
checkeq "…and a regression check on every later merge, exactly as a finding_check" '[{"ac":"F-001","cmd":"sh tests/test_f001.sh","regression_for":"F-001"}]' "$(TJ $T/rq '[.merge_checks[]|select(.regression_for)]|tojson')"

print "== R6: merge-level pins are shown to the wave gate as required coverage =="
M=$(rt assign_wave_merge "{\"run_id\":\"$RQ\"}")
check "the done gate-finding task's runner check runs at the merge" 'sh tests/test_f001.sh' "$(jq -c '.checks' "$(print -r -- "$M" | jq -r .manifest_file)")"
BR=$(TJ $T/rq '.lanes[0].branch')
jq -n --arg b "$BASE" --arg br "$BR" '{wave:1,base_sha:$b,head_sha:"m1",merged:[{lane:"L-1",branch:$br,sha:"m1"}],already:[],conflicts:[],errors:[],verification:[{cmd:"test -f README.md",exit:0,timed_out:false,log:"/dev/null"}],merge_checks:[],local_checks:[],all_checks_passed:true}' > "$(print -r -- "$M" | jq -r .result_path)"
rt record_wave_merge "{\"run_id\":\"$RQ\"}" >/dev/null
G=$(rt open_wave_gate "{\"run_id\":\"$RQ\"}")
ACL=$(print -r -- "$G" | jq -r .ac_list)
check "open_wave_gate returns the AC list for the gate prompts" '- AC-1: add returns the sum of two numbers and rejects anything else — check: `sh tests/test_add.sh` (plan step 1)' "$ACL"
check "…an AC one step delivers lists its pins as written first by that task's lane" '  - pins (their tests were written first, by the lane of T-1):' "$ACL"
check "…an AC several steps deliver lists its pins as required coverage" '  - REQUIRED COVERAGE (several steps deliver this AC, so no lane wrote these tests first; each pin needs a test on the merged head, and a pin without one is a finding):
    - P-3.1: the cli prints the sum of its two arguments' "$ACL"
check "…its text falls back to the plan when the spec has none" '- AC-3: AC-3, delivered by plan steps 3, 4: Write cli; Wire it up — check: `sh tests/test_cli.sh` (plan steps 3, 4)' "$ACL"
check "…and an AC with a no-test line says so" '  - no test planned (refactor: mul is moved, its behaviour does not change)' "$ACL"
check "the verify lane's skeleton takes the AC list and is told what required coverage means" 'Where the AC list marks pins as REQUIRED COVERAGE' "$(print -r -- "$G" | jq -r '.gate_lanes[]|select(.role=="verify")|.prompt_skeleton')"
check "…through the {{AC_LIST}} placeholder" '{{AC_LIST}}' "$(print -r -- "$G" | jq -r '.gate_lanes[]|select(.role=="verify")|.prompt_skeleton')"
rt close_impl_run "{\"run_id\":\"$RQ\",\"outcome\":\"aborted\"}" >/dev/null
check "report: the gate-finding lane's red phase" '- L-1 (T-6): red tests at q2 in tests/test_f001.sh; pins F-001; red iterations 2; review OK' "$(cat $T/rq/.spec-ralph/report.md)"

print "== R6: without a test runner a gate-finding task builds as before =="
RS=$(redrun rs); BASE=$(git -C $T/rs rev-parse HEAD); gftask $T/rs
route $RS T-6 >/dev/null
checkeq "no test runner: the task has no pins" 'false' "$(status $RS | jq -r '.tasks[]|select(.id=="T-6")|has("pins")')"
A=$(assign $RS T-6)
checkeq "…its lane has no phase" 'false false' "$(print -r -- "$A" | jq -r 'has("phase")') $(TJ $T/rs '.lanes[0]|has("phase")')"
checknot "…its command has no red flags" "--phase" "$(print -r -- "$A" | jq -r .command)"
check "…and its prompt is the one it always was" 'This task has no automated check yet. Start with a test that reproduces the finding and fails on the current code, then make it pass.' "$(pf "$A")"
rt reset_lane "{\"run_id\":\"$RS\",\"lane_id\":\"L-1\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$RS\",\"outcome\":\"aborted\"}" >/dev/null

#### END OF SECTIONS
check "stderr clean" "0" "$(grep -vc '^$' $T/stderr.log 2>/dev/null || echo 0)"
print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
