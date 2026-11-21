#!/bin/zsh
# Contract test for the red-first test phase of spec-ralph builds (impl.mjs): pins in the plan ("## Pins",
# "## Test runner"), the red iteration and its validity rules, the red review, green iterations with frozen red
# tests, disputes, the harness facts, gate-finding tasks run red-first, merge-level pins in the gate's AC list, and
# the removed judgments (check strength, mirror tests, path intent).
# Hand-written result.json files stand in for lane-iter and the attester (test-runners.sh covers the real runner).
# Usage: zsh test-red.sh      (lives OUTSIDE $T — the script wipes $T)
set -u
TD=${RT_RED_TD:-${RT_TD:-${0:A:h}}}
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
cp $SERVER/review-tracker.mjs $SERVER/jev.mjs $SERVER/impl.mjs $SERVER/prompts.mjs $SERVER/jev-integrity.mjs $SERVER/test-paths.mjs $SERVER/gate-model.mjs $SERVER/workspace.mjs $SERVER/ports.mjs $SERVER/experiment.mjs $T/srv/ && ln -s $SERVER/node_modules $T/srv/node_modules
export REVIEW_TRACKER_JEV_FAKE=1 REVIEW_TRACKER_STATE_DIR=$T/state REVIEW_TRACKER_COMPANION_ROOT=$TD/../companions SPEC_RALPH_SERVER_ROOT=$TD/..
unset SPEC_RALPH_EXECUTOR_CMD
PATHENV="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

# One tool call against a fresh server copy. stdin stays open until the answer to the call is on disk (not for a
# fixed sleep), so a call takes as long as the server needs and no longer.
source $TD/rt-persist.zsh
rt_start $T/srv/review-tracker.mjs $T/stderr.log
trap rt_stop EXIT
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
  rt create_impl_run "$(jq -nc --arg p $2 --arg r $1 --arg pe "$PATHENV" --argjson x "${3:-{\}}" '{plan_path:$p,repo:$r,path_env:$pe,setup_cmds:[],red_first:true} + $x')" > $T/create.out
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
checkeq "an AC delivered by several steps gives its pins to no task" 'false' "$(TJ $R1 '.tasks[2]|has("pins")')"
checkeq "a no-test line is kept on its AC with kind and reason" 'refactor|mul is moved, its behaviour does not change' "$(TJ $R1 '.acs[]|select(.ac=="AC-2")|"\(.no_test.kind)|\(.no_test.reason)"')"
W1=$(TJ $R1 '.warnings|join("\n")')
check "lint: a pin id that names no AC" 'pins: P-9.1 names AC-9, which is not in the AC trace table; ignored' "$W1"
check "lint: a duplicate pin id" 'pins: duplicate pin id P-1.1 (the first one is kept)' "$W1"
check "lint: …so that AC, whose check runs tests, has neither pins nor a no-test line" 'AC-5: its check `sh tests/test_docs.sh` runs tests, but the AC has no pin and no "no test:" line' "$W1"
check "lint: pins on an AC whose check runs no test" 'AC-4: it has pins, but its check `test -f src/wire.py` runs no test' "$W1"
checkeq "the test runner command is read and stored" 'sh {files}' "$(TJ $R1 .test_runner)"
PV=$("$NODE" $PREVIEW $T/plans/pins.plan.md $R1 2>&1)
checkeq "preview_plan prints the pins per task" '["P-1.1 (AC-1): add(2, 3) returns 5","P-1.2 (AC-1): add rejects a string argument with a TypeError"]' "$(print -r -- "$PV" | jq -c '.tasks[0].pins')"
rt close_impl_run "{\"run_id\":\"$RID1\",\"outcome\":\"aborted\"}" >/dev/null

R1B=$T/r1b; mkrepo $R1B
mkpinplan $T/plans/nopins.plan.md none
RID1B=$(create $R1B $T/plans/nopins.plan.md)
check "a plan without ## Pins is accepted" "i-" "$RID1B"
check "…saying tasks run without a red phase" 'no pins: tasks run without a red phase (the plan has no "## Pins" section)' "$(TJ $R1B '.warnings|join("\n")')"
rt close_impl_run "{\"run_id\":\"$RID1B\",\"outcome\":\"aborted\"}" >/dev/null
R1C=$T/r1c; mkrepo $R1C
mkpinplan $T/plans/emptypins.plan.md 'Pins will be added later.' '## Test runner

Use `sh run-one.sh` for one file, or `no-such-runner-xyz {files}`.'
RID1C=$(create $R1C $T/plans/emptypins.plan.md)
check "a ## Pins section without a pin still builds, with the no-pins warning" 'no pins: tasks run without a red phase (the "## Pins" section lists no pin)' "$(TJ $R1C '.warnings|join("\n")')"
check "a test runner whose program does not resolve is ignored with a warning" '"## Test runner": the program of `no-such-runner-xyz {files}` does not resolve' "$(TJ $R1C '.warnings|join("\n")')"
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
P=$(pf "$A")
check "red prompt: it is the red phase" '# spec-ralph task T-1: Write add (red phase: tests only)' "$P"
check "red prompt: tests only, no implementation and no stubs" 'Write tests only: no implementation, no stub, no placeholder module, no config change' "$P"
check "red prompt: one test per pin with the pin id in the title" "One test per pin, with the pin id in the test's title" "$P"
check "red prompt: the pins" '- P-1.2 (AC-1): add rejects a string argument with a TypeError' "$P"
check "red prompt: the AC text, from the spec beside the plan" '- AC-1: add returns the sum of two numbers and rejects anything else' "$P"
A2=$(assign $RA T-2)
checkeq "a task without pins gets a lane without a phase" 'null false' "$(print -r -- "$A2" | jq -r '.phase') $(TJ $T/ra '.lanes[1]|has("phase") or has("red_iterations") or has("red")')"
ST=$(status $RA)
checkeq "impl_status: the task's pins and the caps" '["P-1.1","P-1.2"] 5 2' "$(print -r -- "$ST" | jq -c '.tasks[0].pins') $(print -r -- "$ST" | jq -r '"\(.lane_iter_cap) \(.red_iter_cap)"')"
check "an interrupted red run is re-dispatched as the same red run" '"red_iteration": 1' "$(rt reset_lane "{\"run_id\":\"$RA\",\"lane_id\":\"L-1\"}" >/dev/null; assign $RA T-1)"

print "== R2: a valid red is recorded and goes to the red review =="
redres $(od "$A") 1 red1
OUT=$(record $RA L-1)
checkeq "valid red: red_ok, lane attesting" 'true attesting active' "$(print -r -- "$OUT" | jq -r '"\(.red_ok) \(.lane_status) \(.task_status)"')"
checkeq "the red record: sha, test files, pins found, checks" 'red1|["tests/test_add.sh"]|{"P-1.1":["tests/test_add.sh"],"P-1.2":["tests/test_add.sh"]}|AC-1:1' "$(TJ $T/ra '.lanes[0].red|"\(.sha)|\(.test_files|tojson)|\(.pins_found|tojson)|\(.checks|map("\(.ac):\(.exit)")|join(","))"')"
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
viol "a pin id in no changed test file" '.pins_found["P-1.2"]=[]' pin-missing "no test file this lane added or changed contains the pin id P-1.2 => write one test per pin and put the canonical pin id in its title or a comment immediately attached to that test" "- no test file this lane added or changed contains the pin id P-1.2. Write one test per pin and put the canonical pin id in its title or a comment immediately attached to that test."
viol "a check that passes" '.checks[0] |= (.exit=0 | .red_valid=false | .red_reason="passes (exit 0): nothing fails without the implementation")' check-passes 'AC-1 `sh tests/test_add.sh` is not a valid red: passes (exit 0)'
viol "a check that found no test file" '.checks[0] |= (.red_valid=false | .red_reason="could not run: no test files found (\"No test files found\")")' check-not-run 'is not a valid red: could not run: no test files found'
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
check "…and so does impl_status" 'assign_lane_iteration T-1 (red iteration 2 of 2)' "$(status $RC | jq -c .next)"
A=$(assign $RC T-1)
redres $(od "$A") 2 c2 '.checks[0] |= (.exit=0 | .red_valid=false | .red_reason="passes (exit 0): nothing fails without the implementation")'; OUT=$(record $RC L-1)
checkeq "an invalid red at the cap: lane and task go back to routing" 'returned returned 2 0' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.task_status) \(.red_iterations) \(.iterations)"')"
check "impl_status names a call the server accepts (the wave has no lane left to run)" '["assign_wave_merge"]' "$(status $RC | jq -c .next)"
A=$(assign $RC T-1)
checkeq "the returned task gets a new lane with a fresh red phase, from the wave base" "L-2 red 1 $BASE" "$(print -r -- "$A" | jq -r '"\(.lane_id) \(.phase) \(.red_iteration) \(.start_from)"')"
redres $(od "$A") 1 c3; record $RC L-2 >/dev/null
jq '(.lanes[1].status)="checking" | (.lanes[1].red_iterations)=2' $T/rc/.spec-ralph/tracker.json > $T/rc.tmp && mv $T/rc.tmp $T/rc/.spec-ralph/tracker.json
check "a red lane at its cap is never given another red run" 'used its 2 red iteration(s) (red_iter_cap)' "$(assign $RC T-1)"
rt close_impl_run "{\"run_id\":\"$RC\",\"outcome\":\"aborted\"}" >/dev/null
RD=$(redrun rd '{"red_iter_cap":1}'); BASE=$(git -C $T/rd rev-parse HEAD)
mkrepo $T/rd2
check "red_iter_cap is bounded" 'red_iter_cap must be <= 20' "$(create $T/rd2 $T/plans/rd.plan.md '{"red_iter_cap":21}'; cat $T/create.out)"

print "== a tracker written before the red phase existed resumes and behaves as before =="
RO=$(redrun ro '{}' none); BASE=$(git -C $T/ro rev-parse HEAD)
route $RO T-1 T-2 >/dev/null
A=$(assign $RO T-1)
# what 1.9.0 wrote: no red cap, no test runner, no AC text, no pins, lanes without phase
jq 'del(.red_iter_cap, .test_runner) | .acs |= map(del(.text, .pins, .no_test)) | .server_version="1.9.0"' $T/ro/.spec-ralph/tracker.json > $T/ro.tmp && mv $T/ro.tmp $T/ro/.spec-ralph/tracker.json
greenres $(od "$A") 1 o1 1 'del(.phase)'; OUT=$(record $RO L-1)
checkeq "a failing iteration: checking, one iteration used" 'checking 1 false' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.iterations) \(has("phase"))"')"
A=$(assign $RO T-1)
greenres $(od "$A") 2 o2 0 'del(.phase)'; OUT=$(record $RO L-1)
checkeq "a passing iteration: attesting" 'attesting 2' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.iterations)"')"
OUT=$(attest $RO L-1 'ATTEST T-1: FIXED — add works')
checkeq "attested FIXED: done" 'done done' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.task_status)"')"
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
check "…run by the cross-vendor attester, read-only, in the lane worktree" "cd '$T/re/.spec-ralph/worktrees/L-1' && node" "$(print -r -- "$AT" | jq -r .command)"
ATP=$(cat "$(print -r -- "$AT" | jq -r .prompt_file)"); AOUT=$(print -r -- "$AT" | jq -r .output_file)
check "red review prompt: what it is" '# spec-ralph red review for T-1: Write add' "$ATP"
check "red review prompt: each pin with the file it was found in" '- P-1.1 (AC-1): add(2, 3) returns 5 — in `tests/test_add.sh`' "$ATP"
check "red review prompt: the diff itself" '+python3 src/add.py 2 3 | grep -qx 5' "$ATP"
check "red review prompt: the failure lines" 'FAIL P-1.1: expected 5' "$ATP"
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
check "impl_status: the next call is the green iteration" '["assign_lane_iteration T-1"]' "$(status $RE | jq -c .next)"
A=$(assign $RE T-1)
checkeq "the first green iteration is run 2 and takes none of the red cap" '2 green' "$(print -r -- "$A" | jq -r '"\(.iteration) \(.phase)"')"
rt close_impl_run "{\"run_id\":\"$RE\",\"outcome\":\"aborted\"}" >/dev/null

print "== R3: a WEAK red review: another red iteration within the cap, green anyway past it; the green cap counts green only =="
RF=$(redrun rf '{"lane_iter_cap":2}'); BASE=$(git -C $T/rf rev-parse HEAD)
route $RF T-1 >/dev/null
A=$(assign $RF T-1); redres $(od "$A") 1 f1; record $RF L-1 >/dev/null
OUT=$(attest $RF L-1 'RED P-1.1: OK — fine
RED P-1.2: WEAK — it only checks that add is defined; assert the TypeError
RED-VERDICT: OK')
checkeq "one WEAK pin makes the review WEAK whatever the verdict line says; red iterations are left, so the lane stays red" 'WEAK ["P-1.2"] red checking' "$(print -r -- "$OUT" | jq -r '"\(.verdict) \(.weak_pins|tojson) \(.phase) \(.lane_status)"')"
check "…impl_status agrees" 'assign_lane_iteration T-1 (red iteration 2 of 2)' "$(status $RF | jq -c .next)"
A=$(assign $RF T-1)
checkeq "the retry is a red run" 'red 2' "$(print -r -- "$A" | jq -r '"\(.phase) \(.red_iteration)"')"
redres $(od "$A") 2 f2; record $RF L-1 >/dev/null
OUT=$(attest $RF L-1 'RED P-1.1: OK — fine
RED P-1.2: WEAK — still vacuous
RED-VERDICT: WEAK')
checkeq "WEAK at the red cap: the lane goes green anyway" 'WEAK green checking 2' "$(print -r -- "$OUT" | jq -r '"\(.verdict) \(.phase) \(.lane_status) \(.red_iterations)"')"
checkeq "…with the verdict and the weak pins on the red record" 'WEAK P-1.2 still vacuous f2' "$(TJ $T/rf '.lanes[0].red|"\(.review) \(.weak_pins[0].pin) \(.weak_pins[0].reason) \(.sha)"')"
A=$(assign $RF T-1)
greenres $(od "$A") 3 f3 1; OUT=$(record $RF L-1)
A=$(assign $RF T-1); greenres $(od "$A") 4 f4 1; OUT=$(record $RF L-1)
checkeq "the second failing green iteration reaches lane_iter_cap 2: returned (two red runs did not use it up earlier)" 'returned returned 2' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.task_status) \(.iterations)"')"
check "a green lane at its cap keeps its branch for the next lane" "T-1-l1" "$(TJ $T/rf '.tasks[0].last_branch')"
A=$(assign $RF T-1)
checkeq "the lane that continues that branch is green and inherits the red record" 'L-2 green f2 WEAK' "$(print -r -- "$A" | jq -r '"\(.lane_id) \(.phase)"') $(TJ $T/rf '.lanes[1].red|"\(.sha) \(.review)"')"
rt close_impl_run "{\"run_id\":\"$RF\",\"outcome\":\"aborted\"}" >/dev/null
RG=$(redrun rg); BASE=$(git -C $T/rg rev-parse HEAD)
route $RG T-1 >/dev/null
A=$(assign $RG T-1); redres $(od "$A") 1 g1; record $RG L-1 >/dev/null
OUT=$(attest $RG L-1 'RED P-1.1: OK — fine
RED P-1.2: OK — fine
RED-VERDICT: WEAK')
checkeq "a WEAK verdict line with every pin OK is still WEAK" 'WEAK [] red' "$(print -r -- "$OUT" | jq -r '"\(.verdict) \(.weak_pins|tojson) \(.phase)"')"
rt close_impl_run "{\"run_id\":\"$RG\",\"outcome\":\"aborted\"}" >/dev/null

print "== R4: green iterations: the red tests are frozen relative to the red commit =="
RH=$(redrun rh); BASE=$(git -C $T/rh rev-parse HEAD); gored $RH red1 T-2
check "a green run after red is told the red commit and the red test files" "'--red-sha' 'red1' '--red-base' '$BASE' '--red-files' '[\"tests/test_add.sh\"]'" "$(print -r -- "$A" | jq -r .command)"
checkeq "red provenance stores the wave base" "$BASE" "$(TJ $T/rh '.lanes[0].red.base_sha')"
P=$(pf "$A")
check "green prompt: frozen at the red commit, naming the files" 'They are frozen at commit red1: `tests/test_add.sh`.' "$P"
check "green prompt: a wrong red test needs a concrete correction" 'propose a minimal, separate correction and report `RED-DISPUTE <pin>: <reason>`' "$P"
greenres $(od "$A") 2 h2 0 ".red_tests_changed=$CHANGED | .disputes=[]"; OUT=$(record $RH L-1)
checkeq "every check passes but a red test was changed: the iteration fails" 'false red-test-changed checking' "$(print -r -- "$OUT" | jq -r '"\(.all_passed) \(.failing[0].exit) \(.lane_status)"')"
A=$(assign $RH T-1); P=$(pf "$A")
check "the next prompt restores only affected hunks" 'Restore only the affected hunks using red1 as the reference.' "$P"
checknot "…not from the wave base, where it does not exist" "git checkout $BASE -- tests/test_add.sh" "$P"
# the step text naming the file exempts a check script or a protected file, never a red test
jq '.tasks[0].step_text += " Also see tests/test_add.sh."' $T/rh/.spec-ralph/tracker.json > $T/rh.tmp && mv $T/rh.tmp $T/rh/.spec-ralph/tracker.json
greenres $(od "$A") 3 h3 0 '.red_tests_changed=[{path:"tests/test_add.sh",status:"D",removed_count:null,removed:[]}] | .disputes=[]'; OUT=$(record $RH L-1)
checkeq "a deleted red test fails the iteration, even when the step text names the file" 'red-test-changed checking' "$(print -r -- "$OUT" | jq -r '"\(.failing[0].exit) \(.lane_status)"')"
A=$(assign $RH T-1); greenres $(od "$A") 4 h4 0; OUT=$(record $RH L-1)
checkeq "a result that does not say whether the red tests changed fails the iteration (it is not taken on trust)" 'red-not-measured checking' "$(print -r -- "$OUT" | jq -r '"\(.failing[0].exit) \(.lane_status)"')"
A=$(assign $RH T-1)
greenres $(od "$A") 5 h5 0 '.red_tests_changed=[] | .red_preexisting_changed=[{path:"tests/test_add.sh",status:"M",removed_count:1,removed:["const expectEqual = (a, b) => assert.equal(a, b);"]}] | .disputes=[] | .test_files_changed={modified:["tests/test_add.sh"],deleted:[],added:["tests/test_more.sh"]} | .changed_files += [{status:"A",path:"tests/test_more.sh"}]'; OUT=$(record $RH L-1)
checkeq "added tests and added lines are allowed: the lane goes to its attestation" 'true attesting [] 4 1' "$(print -r -- "$OUT" | jq -r '"\(.all_passed) \(.lane_status) \(.red_tests_changed|tojson) \(.iterations)"') $(TJ $T/rh '.lanes[0].red_iterations')"
AT=$(rt assign_lane_attest "{\"run_id\":\"$RH\",\"lane_id\":\"L-1\"}"); ATP=$(cat "$(print -r -- "$AT" | jq -r .prompt_file)")
checkeq "after the red phase assign_lane_attest is the task's attestation again" 'null' "$(print -r -- "$AT" | jq -r .kind)"
checkeq "a changed pre-existing line in a red file does not fail the iteration, and is recorded" 'tests/test_add.sh 1' "$(print -r -- "$OUT" | jq -r '.red_preexisting_changed[0]|"\(.path) \(.removed_count)"')"
check "harness facts: the attester is told pre-existing lines of a red file changed, and what to check" 'Lines that were in the red test files BEFORE the red phase were removed or rewritten: `tests/test_add.sh` (1 line(s), e.g. `const expectEqual = (a, b) => assert.equal(a, b);`)' "$ATP"
check "…with the diff to read and the consequence" 'and check that no red test now passes without the pinned behaviour; if one does, the task is not FIXED.' "$ATP"
check "harness facts: the red record replaces 'failed before the change'" "- Red phase: the tests for this task's pins were written before any implementation, at commit red1, in \`tests/test_add.sh\`." "$ATP"
print -r -- 'ATTEST T-1: FIXED — add works and the red tests pass' > "$(print -r -- "$AT" | jq -r .output_file)"
checkeq "FIXED: done" 'done done' "$(rt record_lane_attest "{\"run_id\":\"$RH\",\"lane_id\":\"L-1\"}" | jq -r '"\(.lane_status) \(.task_status)"')"
# a lane without a red phase: the base failure is stated for what it is
A2=$(assign $RH T-2)
jq -n --arg b "$BASE" '{iter:1,phase:"green",executor_exit:0,committed:true,base_sha:$b,head_sha:"m1",setup:[],diff_base:$b,base_checks:[{ac:"AC-2",cmd:"sh tests/test_mul.sh",exit:127}],
  checks:[{ac:"AC-2",cmd:"sh tests/test_mul.sh",exit:0,timed_out:false,log:"/dev/null"}],all_passed:true,changed_files:[{status:"A",path:"src/mul.py"}],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:[]}}' > $(od "$A2")/result.json
record $RH L-2 >/dev/null
ATP=$(cat "$(rt assign_lane_attest "{\"run_id\":\"$RH\",\"lane_id\":\"L-2\"}" | jq -r .prompt_file)")
check "harness facts without a red phase: a failing base check is not called proof" '- AC-2 `sh tests/test_mul.sh` failed before the change (exit 127); no red phase ran, so this does not show that a test fails without the behaviour' "$ATP"
# the task is reopened after its red tests landed: the new lane starts from the wave base without a second red phase
jq '(.lanes[0].merged)=true | (.tasks[0].status)="returned"' $T/rh/.spec-ralph/tracker.json > $T/rh.tmp && mv $T/rh.tmp $T/rh/.spec-ralph/tracker.json
A=$(assign $RH T-1)
checkeq "a task whose red tests already landed gets a green lane from the wave base" "L-3 green $BASE" "$(print -r -- "$A" | jq -r '"\(.lane_id) \(.phase) \(.start_from)"')"
rt reset_lane "{\"run_id\":\"$RH\",\"lane_id\":\"L-3\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$RH\",\"outcome\":\"aborted\"}" >/dev/null
REP=$(cat $T/rh/.spec-ralph/report.md)
check "report: the lane's red record" '- L-1 (T-1): red tests at red1 in tests/test_add.sh; pins P-1.1, P-1.2; red iterations 1; review OK' "$REP"
check "report: a lane that ran no red phase although its task has pins" '- L-3 (T-1): no red phase (the red tests of L-1 (red1) are already on the wave base)' "$REP"

# a red record whose base cannot be found (an older record whose wave is gone): --red-base is left out, so the runner
# keeps the whole-file freeze, instead of being passed the text "null"
RB=$(redrun rb); BASE=$(git -C $T/rb rev-parse HEAD); gored $RB red1
greenres $(od "$A") 2 h2 1 '.red_tests_changed=[] | .disputes=[]'; record $RB L-1 >/dev/null
jq 'del(.lanes[0].red.base_sha) | .lanes[0].wave = 99' $T/rb/.spec-ralph/tracker.json > $T/rb.tmp && mv $T/rb.tmp $T/rb/.spec-ralph/tracker.json
A=$(assign $RB T-1)
check "a red record without a known base still gets the red commit" "'--red-sha' 'red1' '--red-files'" "$(print -r -- "$A" | jq -r .command)"
checknot "…and no --red-base" "--red-base" "$(print -r -- "$A" | jq -r .command)"
rt close_impl_run "{\"run_id\":\"$RB\",\"outcome\":\"aborted\"}" >/dev/null

print "== R4: approved corrections retain protection for a rejected sibling pin =="
RI=$(redrun ri); BASE=$(git -C $T/ri rev-parse HEAD)
git -C $T/ri switch -qc snapshots
mkdir -p $T/ri/tests
cat > $T/ri/tests/test_add.sh <<'EOF'
# P-1.1: checks the sum
check_sum() {
  check_value 5
}

# P-1.2: checks the error
check_error() {
  check_value TypeError
}
EOF
git -C $T/ri add -A && git -C $T/ri commit -qm red
REDSHA=$(git -C $T/ri rev-parse HEAD)
sed 's/check_value 5/check_value 6/;s/TypeError/ValueError/' $T/ri/tests/test_add.sh > $T/candidate
cp $T/candidate $T/ri/tests/test_add.sh
git -C $T/ri commit -qam mixed
MIXED=$(git -C $T/ri rev-parse HEAD)
sed 's/check_value 6/check_value 5/' $T/candidate > $T/ri/tests/test_add.sh
printf '\n%s\n' 'check_unrelated() { check_value sentinel; }' >> $T/ri/tests/test_add.sh
git -C $T/ri commit -qam restored
RESTORED=$(git -C $T/ri rev-parse HEAD)
awk '/ValueError/ { sub("ValueError", "OtherError"); print; getline; print "} # unrelated edit"; next } { print }' $T/ri/tests/test_add.sh > $T/candidate
cp $T/candidate $T/ri/tests/test_add.sh
git -C $T/ri commit -qam changed-again
CHANGED_AGAIN=$(git -C $T/ri rev-parse HEAD)
git -C $T/ri switch -q main
gored $RI $REDSHA
# Simulate an open run upgraded after a file-wide approval was recorded.
TRACKER=$T/ri/.spec-ralph/tracker.json
jq '.lanes[0].red |= (.released=["tests/test_add.sh"] | .disputes=[{pin:"P-1.2",ruling:"UPHELD",reason:"spec says ValueError"}])' $TRACKER > $T/upgraded
mv $T/upgraded $TRACKER
greenres $(od "$A") 2 $MIXED 0 ".red_tests_changed=$CHANGED | .disputes=[{pin:\"P-1.1\",reason:\"change sum\"}]"
OUT=$(record $RI L-1)
checkeq "a pending dispute does not exempt any red change" 'attesting red-test-changed' "$(print -r -- "$OUT" | jq -r '[.lane_status,.failing[0].exit]|join(" ")')"
checkeq "the old file release is reopened for review of the actual patch" legacy_release "$(print -r -- "$OUT" | jq -r '.disputes[]|select(.pin=="P-1.2").source')"
OUT=$(attest $RI L-1 'DISPUTE P-1.2: UPHELD — no hunk
DISPUTE P-1.1: REJECTED — sum stands')
check "an upheld dispute needs an exact hunk" 'must name the exact candidate hunk IDs' "$OUT"
OUT=$(attest $RI L-1 'DISPUTE P-1.2: UPHELD — H-2 — spec says ValueError
DISPUTE P-1.1: REJECTED — sum stands')
checkeq "an approved hunk does not clear the rejected sibling change" 'checking 1 P-1.2' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.approved_corrections|length) \(.approved_corrections[0].pin)"')"
check "the restore guidance identifies only the unapproved hunk" 'unapproved changes at red line(s) 3' "$(print -r -- "$OUT" | jq -r '.restore[0]')"
A=$(assign $RI T-1)
greenres $(od "$A") 3 $CHANGED_AGAIN 0 ".red_tests_changed=$CHANGED | .disputes=[{pin:\"P-1.2\",reason:\"try a different correction\"}]"
OUT=$(record $RI L-1)
check "editing an approved correction requires a fresh review" 'approved correction for P-1.2' "$OUT"
OUT=$(attest $RI L-1 'DISPUTE P-1.2: UPHELD — H-1 — accept a larger hunk')
check "a hunk that overlaps and expands a previous approval must be separated" 'overlaps a prior approval' "$OUT"
attest $RI L-1 'DISPUTE P-1.2: NEEDS-CORRECTION — separate the edits' >/dev/null
A=$(assign $RI T-1)
greenres $(od "$A") 4 $RESTORED 0 ".red_tests_changed=$CHANGED | .disputes=[]"
OUT=$(record $RI L-1)
checkeq "only the exact approved correction passes the freeze" 'attesting true' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.all_passed)"')"
rt close_impl_run "{\"run_id\":\"$RI\",\"outcome\":\"aborted\"}" >/dev/null

print "== R4: a dispute without an edit, rejected; a rejected test cannot be edited or disputed again; a ruling at the cap =="
RJ=$(redrun rj '{"lane_iter_cap":3}'); BASE=$(git -C $T/rj rev-parse HEAD); gored $RJ
greenres $(od "$A") 2 j2 1 '.red_tests_changed=[] | .disputes=[{pin:"P-1.1",reason:"the test expects 6"}]'; OUT=$(record $RJ L-1)
checkeq "a failing iteration that disputes a red test it left alone goes to the attester, not into another iteration" 'attesting 1 []' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.iterations) \(.disputes[0].changed|tojson)"')"
AT=$(rt assign_lane_attest "{\"run_id\":\"$RJ\",\"lane_id\":\"L-1\"}"); ATP=$(cat "$(print -r -- "$AT" | jq -r .prompt_file)")
print -r -- 'DISPUTE P-1.1: REJECTED — the plan step says add(2, 3) returns 5 and the test expects 5' > "$(print -r -- "$AT" | jq -r .output_file)"
OUT=$(rt record_lane_attest "{\"run_id\":\"$RJ\",\"lane_id\":\"L-1\"}")
checkeq "REJECTED: recorded like a PARTIAL: the lane iterates again" 'PARTIAL ["P-1.1"] [] checking' "$(print -r -- "$OUT" | jq -r '"\(.stance) \(.rejected|tojson) \(.restore|tojson) \(.lane_status)"')"
A=$(assign $RJ T-1); P=$(pf "$A")
check "…and what it means" '- P-1.1: REJECTED — the plan step says add(2, 3) returns 5 and the test expects 5. The test stands: change the implementation, not the test.' "$P"
greenres $(od "$A") 3 j3 0 ".red_tests_changed=$CHANGED | .disputes=[{pin:\"P-1.1\",reason:\"again\"}]"; OUT=$(record $RJ L-1)
checkeq "editing the test of a rejected dispute fails the iteration; disputing the pin again is ignored" 'red-test-changed checking [{"pin":"P-1.1","why":"already ruled REJECTED"}]' "$(print -r -- "$OUT" | jq -r '"\(.failing[0].exit) \(.lane_status) \(.disputes_ignored|tojson)"')"
A=$(assign $RJ T-1); P=$(pf "$A")
greenres $(od "$A") 4 j4 1 ".red_tests_changed=$CHANGED | .disputes=[{pin:\"P-1.2\",reason:\"wrong error type\"}]"; OUT=$(record $RJ L-1)
checkeq "a dispute raised in the last green iteration still gets its ruling (the lane is not returned first)" 'attesting 3' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.iterations)"')"
OUT=$(attest $RJ L-1 'DISPUTE P-1.2: REJECTED — TypeError is what the plan step says')
checkeq "REJECTED with no green iteration left: lane and task returned, with hunk restore guidance" 'returned returned ["red test tests/test_add.sh was changed (1 line(s) of the frozen test removed or rewritten). Restore only the affected hunks using red1 as the reference."]' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.task_status) \(.restore|tojson)"')"
check "impl_status names an accepted call" '["assign_wave_merge"]' "$(status $RJ | jq -c .next)"
A=$(assign $RJ T-1)
checkeq "the lane that continues the branch inherits the red record with both rulings and stays frozen" 'L-2 green 2' "$(print -r -- "$A" | jq -r '"\(.lane_id) \(.phase)"') $(TJ $T/rj '.lanes[-1].red.disputes|length')"
rt reset_lane "{\"run_id\":\"$RJ\",\"lane_id\":\"L-2\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$RJ\",\"outcome\":\"aborted\"}" >/dev/null

print "== R4: a dispute without a patch grants no exception; a quiet dispute needs no ruling =="
RK=$(redrun rk); BASE=$(git -C $T/rk rev-parse HEAD); gored $RK
greenres $(od "$A") 2 k2 1 '.red_tests_changed=[] | .disputes=[{pin:"P-1.1",reason:"the test expects 6"}]'; record $RK L-1 >/dev/null
OUT=$(attest $RK L-1 'DISPUTE P-1.1: NEEDS-CORRECTION — the plan step says 5, the test expects 6')
checkeq "the patchless dispute grants no exception" 'checking [] PARTIAL' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.approved_corrections|tojson) \(.stance)"')"
A=$(assign $RK T-1)
check "the next prompt requests a concrete correction" 'Submit the minimal correction with a new dispute.' "$(pf "$A")"
greenres $(od "$A") 3 k3 0 ".red_tests_changed=$CHANGED | .disputes=[]"; OUT=$(record $RK L-1)
checkeq "editing without a hunk approval fails" 'checking red-test-changed' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.failing[0].exit)"')"
rt close_impl_run "{\"run_id\":\"$RK\",\"outcome\":\"aborted\"}" >/dev/null
RL=$(redrun rl); BASE=$(git -C $T/rl rev-parse HEAD); gored $RL
# freezing the files is not enough if the runner is told to skip them: a check that exits 0 without running a test
greenres $(od "$A") 2 l2 0 '.red_tests_changed=[] | .disputes=[] | .checks[0].non_run="no tests found (\"No tests found\")"'; OUT=$(record $RL L-1)
checkeq "a check that passes without running a test is not a pass: the iteration fails" 'false passed-without-running checking' "$(print -r -- "$OUT" | jq -r '"\(.all_passed) \(.failing[0].exit) \(.lane_status)"')"
A=$(assign $RL T-1)
check "…and the next prompt says what to undo" 'The red tests must run and pass: undo whatever makes the check skip them' "$(pf "$A")"
greenres $(od "$A") 3 l3 0 '.red_tests_changed=[] | .disputes=[{pin:"P-1.2",reason:"I would have tested more"}]'; OUT=$(record $RL L-1)
checkeq "a dispute on a test that was left alone and passes needs no ruling" 'attesting false assign_lane_attest' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(has("disputes")) \(.next)"')"
AT=$(rt assign_lane_attest "{\"run_id\":\"$RL\",\"lane_id\":\"L-1\"}")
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
OUT=$(attest $RM L-1 'DISPUTE P-1.1: UPHELD — H-1 — ok')
AT=$(rt assign_lane_attest "{\"run_id\":\"$RM\",\"lane_id\":\"L-1\"}")
check "…and the final attester must answer the flag" 'J-1: assertion likely weakened or removed in `tests/test_add.sh`' "$(cat "$(print -r -- "$AT" | jq -r .prompt_file)")"
rt close_impl_run "{\"run_id\":\"$RM\",\"outcome\":\"aborted\"}" >/dev/null

print "== R4: insertion-only edits to a red-created Rust file require integrity review =="
RA=$(redrun rust-insert); BASE=$(git -C $T/rust-insert rev-parse HEAD)
git -C $T/rust-insert switch -qc snapshots
mkdir -p $T/rust-insert/tests
F=$T/rust-insert/tests/profile.rs
cat > $F <<'EOF'
// P-1.1: verifies the selected model
#[test]
fn selected_model() {
    assert_eq!(selected(), "model-a");
}

// P-1.2: verifies effort
#[test]
fn selected_effort() {
    assert_eq!(effort(), "high");
}
EOF
git -C $T/rust-insert add -A && git -C $T/rust-insert commit -qm red
REDSHA=$(git -C $T/rust-insert rev-parse HEAD)
cp $F $T/original
awk '/^fn selected_model/ { print "#[ignore] // [disabled]" } /^fn selected_effort/ { print "#[cfg(any())]" } { print } /^fn selected_model/ { print "    return;" }' $T/original > $F
git -C $T/rust-insert commit -qam insert
INSERT=$(git -C $T/rust-insert rev-parse HEAD)
git -C $T/rust-insert switch -q main
route $RA T-1 >/dev/null
A=$(assign $RA T-1)
redres $(od "$A") 1 $REDSHA 'walk(if . == "tests/test_add.sh" then "tests/profile.rs" else . end)'
record $RA L-1 >/dev/null
attest $RA L-1 'RED P-1.1: OK — canonical tag on test
RED P-1.2: OK — canonical tag on test
RED-VERDICT: OK' >/dev/null
A=$(assign $RA T-1)
greenres $(od "$A") 2 $INSERT 0 'walk(if . == "tests/test_add.sh" then "tests/profile.rs" else . end) | .red_tests_changed=[]'
OUT=$(record $RA L-1)
checkeq "added red file is independently selected for Jev despite zero removed lines" 'attesting tests/profile.rs' "$(print -r -- "$OUT" | jq -r '"\(.lane_status) \(.integrity_flags.test_disabled[0].file)"')"
reset=$(rt reset_lane "{\"run_id\":\"$RA\",\"lane_id\":\"L-1\"}")
A=$(assign $RA T-1)
NEW=$(print -r -- "$A" | jq -r .lane_id)
greenres $(od "$A") 1 $INSERT 0 'walk(if . == "tests/test_add.sh" then "tests/profile.rs" else . end) | .red_tests_changed=[]'
OUT=$(rt record_lane_iteration "{\"run_id\":\"$RA\",\"lane_id\":\"$NEW\",\"jev\":false,\"jev_skip_reason\":\"offline classifier\"}")
checkeq "jev:false still runs the heuristic: the added #[ignore] is flagged as a disabled test (J-1; the red file review is J-2)" 'heuristic tests/profile.rs' "$(print -r -- "$OUT" | jq -r '"\(.test_edit_pass) \(.integrity_flags.test_disabled[0].file)"')"
for passno in 1 2; do
  OUT=$(attest $RA $NEW 'ATTEST T-1: FIXED — command passed')
  checkeq "skipped Jev requires explicit disposition on review $passno" true "$(print -r -- "$OUT" | jq -r .needs_reattest)"
done
OUT=$(attest $RA $NEW 'FLAG J-1: PROBLEM — skipped tests and an early return
FLAG J-2: PROBLEM — the red file now skips its tests
ATTEST T-1: FIXED — command passed')
checkeq "a disabled test finding blocks a FIXED verdict" PARTIAL "$(print -r -- "$OUT" | jq -r .stance)"
rt close_impl_run "{\"run_id\":\"$RA\",\"outcome\":\"aborted\"}" >/dev/null

print "== a lane reset in its red phase proved nothing: the next lane starts red again, from the wave base =="
RN=$(redrun rn); BASE=$(git -C $T/rn rev-parse HEAD)
route $RN T-1 >/dev/null
A=$(assign $RN T-1); redres $(od "$A") 1 n1 '.pins_found["P-1.2"]=[]'; record $RN L-1 >/dev/null
OUT=$(rt reset_lane "{\"run_id\":\"$RN\",\"lane_id\":\"L-1\"}")
checkeq "reset_lane takes a lane between red iterations back to routing" 'returned returned' "$(print -r -- "$OUT" | jq -r '"\(.status) \(.task_status)"')"
A=$(assign $RN T-1)
checkeq "no red evidence was recorded: the next lane is red, from the wave base, not on the old branch" "L-2 red $BASE" "$(print -r -- "$A" | jq -r '"\(.lane_id) \(.phase)"') $(TJ $T/rn '.lanes[1].start_from')"
rt reset_lane "{\"run_id\":\"$RN\",\"lane_id\":\"L-2\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$RN\",\"outcome\":\"aborted\"}" >/dev/null

print "== R5: the removed judgments are gone; create_impl_run makes no model call =="
# no fake Jev and no API key: any model call would fail, so a create that succeeds made none
mkrepo $T/rr; mkpinplan $T/plans/rr.plan.md 'none' '## Protected paths

- `fixtures/**` golden outputs'
sed -i '' 's/Create `src\/add.py` with add()./Create `src\/add.py` with add(). [edit-ok] Regenerate the golden outputs; `fixtures\/named.json` is the one to edit./' $T/plans/rr.plan.md
RR=$( (unset REVIEW_TRACKER_JEV_FAKE TYPESAFE_API_KEY; HOME=$T/nohome create $T/rr $T/plans/rr.plan.md) )
check "create_impl_run succeeds with no Jev backend at all" "i-" "$RR"
BASE=$(git -C $T/rr rev-parse HEAD)
route $RR T-1 T-2 >/dev/null
A=$(assign $RR T-1)
# a protected file the step does not name literally: the step text says [edit-ok], which the removed path-intent
# question (fake Jev) would have read as "the step asks for it"
greenres $(od "$A") 1 r1 0 '.changed_files += [{status:"M",path:"fixtures/golden.json"},{status:"M",path:"fixtures/named.json"}] | .test_files_changed={modified:[],deleted:[],added:["tests/test_add.sh"]}'
OUT=$(record $RR L-1)
checkeq "a protected file the step does not name literally fails the iteration: no model judges intent" '["fixtures/golden.json"]' "$(print -r -- "$OUT" | jq -c '[.failing[]|select(.exit=="protected-path")|.path]')"
checkeq "…the one the step names is exempt (the literal match)" 'checking' "$(print -r -- "$OUT" | jq -r .lane_status)"
rt close_impl_run "{\"run_id\":\"$RR\",\"outcome\":\"aborted\"}" >/dev/null

print "== R6: a gate-finding task runs red-first when the plan has a test runner =="
# the task record_wave_gate creates for an adopted finding (test-impl.sh covers its creation), put in by hand
gftask() { jq '.task_seq=6 | .tasks += [{id:"T-6",title:"Gate finding F-001: docs.md does not mention mul",plan_step:null,step_text:"MAJOR finding F-001 at docs.md from the wave 1 gate review:\ndocs.md does not mention mul\n\nSuggested fix: describe mul",depends_on:[],ac_refs:[],local_checks:[],attest_only:true,status:"pending",source:"gate-finding",finding_id:"F-001",history:[]}]' $1/.spec-ralph/tracker.json > $1.tmp && mv $1.tmp $1/.spec-ralph/tracker.json; }
RQ=$(redrun rq '{}' '' '## Test runner

Run one test file with `sh {files}`.'); BASE=$(git -C $T/rq rev-parse HEAD); gftask $T/rq
route $RQ T-6 >/dev/null
checkeq "impl_status: the finding id is the task's pin" '["F-001"]' "$(status $RQ | jq -c '.tasks[]|select(.id=="T-6")|.pins')"
A=$(assign $RQ T-6); CMD=$(print -r -- "$A" | jq -r .command); P=$(pf "$A")
checkeq "a gate-finding task starts in a red phase" 'red 1' "$(print -r -- "$A" | jq -r '"\(.phase) \(.red_iteration)"')"
check "…and the plan's test runner" "'--test-runner' 'sh {files}'" "$CMD"
check "red prompt: the finding is the pin" '- F-001: docs.md does not mention mul' "$P"
jq -n --arg b "$BASE" '{iter:1,phase:"red",executor_exit:0,committed:false,base_sha:$b,head_sha:$b,setup:[],diff_base:$b,checks:[],all_passed:true,changed_files:[],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:[]},pins_found:{"F-001":[]}}' > $(od "$A")/result.json
OUT=$(record $RQ L-1)
check "no test file written: no runner check ran, which is not a valid red" 'no check ran: the test runner `sh {files}` runs over the test files the lane adds or changes, and there was none' "$(print -r -- "$OUT" | jq -r '.failing|map(.reason)|join("\n")')"
A=$(assign $RQ T-6)
jq -n --arg b "$BASE" '{iter:2,phase:"red",executor_exit:0,committed:true,base_sha:$b,head_sha:"q2",setup:[],diff_base:$b,
  checks:[{ac:null,cmd:"sh tests/test_f001.sh",red_runner:true,exit:1,timed_out:false,log:"/dev/null",red_valid:true,red_reason:"fails on a test failure (exit 1)"}],all_passed:false,
  changed_files:[{status:"A",path:"tests/test_f001.sh"}],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:["tests/test_f001.sh"]},pins_found:{"F-001":["tests/test_f001.sh"]}}' > $(od "$A")/result.json
OUT=$(record $RQ L-1)
checkeq "a valid red: the runner over the red test files is recorded as the lane's check" 'true attesting F-001 sh tests/test_f001.sh' "$(print -r -- "$OUT" | jq -r '"\(.red_ok) \(.lane_status)"') $(TJ $T/rq '.lanes[0].red.runner_check|"\(.ac) \(.cmd)"')"
attest $RQ L-1 'RED F-001: OK — the test greps docs.md for mul
RED-VERDICT: OK' >/dev/null
A=$(assign $RQ T-6)
checkeq "the green iteration runs the runner check" '[{"ac":"F-001","cmd":"sh tests/test_f001.sh"}]' "$(jq -c . $T/rq/.spec-ralph/${RQ:2:8}/lanes/L-1/checks.json)"
jq -n --arg b "$BASE" '{iter:3,phase:"green",executor_exit:0,committed:true,base_sha:"q2",head_sha:"q3",setup:[],diff_base:$b,
  checks:[{ac:"F-001",cmd:"sh tests/test_f001.sh",exit:0,timed_out:false,log:"/dev/null"}],all_passed:true,red_tests_changed:[],disputes:[],
  changed_files:[{status:"A",path:"tests/test_f001.sh"},{status:"M",path:"docs.md"}],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:["tests/test_f001.sh"]}}' > $(od "$A")/result.json
record $RQ L-1 >/dev/null
OUT=$(attest $RQ L-1 'ATTEST T-6: FIXED — docs.md now describes mul and the red test passes')
check "the attester sees the check and what it recorded" '- F-001: `sh tests/test_f001.sh` -> exit 0' "$(cat "$(jq -r .prompt_file $T/attest.out)")"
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
check "…an AC several steps deliver lists its pins as required coverage" '  - REQUIRED COVERAGE (several steps deliver this AC, so no lane wrote these tests first; each pin needs a test on the merged head, and a pin without one is a finding):
    - P-3.1: the cli prints the sum of its two arguments' "$ACL"
check "the verify lane's skeleton takes the AC list and is told what required coverage means" 'Where the AC list marks pins as REQUIRED COVERAGE' "$(print -r -- "$G" | jq -r '.gate_lanes[]|select(.role=="verify")|.prompt_skeleton')"
rt close_impl_run "{\"run_id\":\"$RQ\",\"outcome\":\"aborted\"}" >/dev/null
check "report: the gate-finding lane's red phase" '- L-1 (T-6): red tests at q2 in tests/test_f001.sh; pins F-001; red iterations 2; review OK' "$(cat $T/rq/.spec-ralph/report.md)"

print "== R6: without a test runner a gate-finding task builds as before =="
RS=$(redrun rs); BASE=$(git -C $T/rs rev-parse HEAD); gftask $T/rs
route $RS T-6 >/dev/null
checkeq "no test runner: the task has no pins" 'false' "$(status $RS | jq -r '.tasks[]|select(.id=="T-6")|has("pins")')"
A=$(assign $RS T-6)
checkeq "…its lane has no phase" 'false false' "$(print -r -- "$A" | jq -r 'has("phase")') $(TJ $T/rs '.lanes[0]|has("phase")')"
rt reset_lane "{\"run_id\":\"$RS\",\"lane_id\":\"L-1\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$RS\",\"outcome\":\"aborted\"}" >/dev/null

print "== hand-over keeps the red-first obligations: pins move with the work =="
# (a) a pinned task closed in favour of an unpinned one: the replacement takes the pins and starts red
RH=$(redrun rh); BASE=$(git -C $T/rh rev-parse HEAD)
checkeq "T-1 holds its pins, T-2 none" '[["P-1.1","P-1.2"],null]' "$(status $RH | jq -c '[(.tasks[]|select(.id=="T-1")|.pins), (.tasks[]|select(.id=="T-2")|.pins)]')"
OUT=$(rt resolve_task "{\"run_id\":\"$RH\",\"task_id\":\"T-1\",\"resolution\":\"superseded_by\",\"by_task\":\"T-2\",\"reason\":\"T-2 does it now\"}")
checkeq "an unpinned task that takes over a pinned one takes its pins; the closed task keeps none" '[["P-1.1","P-1.2"],null]' "$(status $RH | jq -c '[(.tasks[]|select(.id=="T-2")|.pins), (.tasks[]|select(.id=="T-1")|.pins)]')"
check "…and the hand-over record names them" '"pins": [' "$OUT"
route $RH T-2 >/dev/null
checkeq "…so the replacement's lane starts in a red phase" 'red' "$(assign $RH T-2 | jq -r .phase)"
rt reset_lane "{\"run_id\":\"$RH\",\"lane_id\":\"L-1\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$RH\",\"outcome\":\"aborted\"}" >/dev/null

print "== a bundle that covers gate findings runs red-first when the plan has a test runner =="
# (b) covers_findings: the proposed bundle owner has the finding ids as its pins, like a gate-finding task
RB=$(redrun rbn '{}' '' '## Test runner

Run one test file with `sh {files}`.'); BASE=$(git -C $T/rbn rev-parse HEAD)
GRB=$T/rbn-gate; mkdir -p $GRB
GRID=$(rt create_run "{\"name\":\"spec-ralph-gate-rbn\",\"mode\":\"combo\",\"lanes\":[{\"lane\":\"codex\",\"role\":\"verify\"},{\"lane\":\"grok\",\"role\":\"attack\"}],\"base_dir\":\"$GRB\"}" | jq -r .run_id)
rt ledger_add "{\"run_id\":\"$GRID\",\"severity\":\"MAJOR\",\"description\":\"docs.md does not mention mul\",\"lane\":\"codex\",\"repro\":\"grep -c mul docs.md\"}" >/dev/null
jq --arg g "$GRID" '.gate_run_id=$g' $T/rbn/.spec-ralph/tracker.json > $T/rbn.tmp && mv $T/rbn.tmp $T/rbn/.spec-ralph/tracker.json
OUT=$(rt route_wave "{\"run_id\":\"$RB\",\"candidates\":[{\"new\":{\"title\":\"Document mul\",\"ac_refs\":[\"AC-5\"],\"rationale\":\"describe mul in docs.md\",\"covers_findings\":[\"F-001\"]}}]}")
BT=$(print -r -- "$OUT" | jq -r '.picked[0]')
checkeq "the bundle's finding id is its pin" '["F-001"]' "$(status $RB | jq -c --arg t "$BT" '.tasks[]|select(.id==$t)|.pins')"
A=$(assign $RB $BT)
checkeq "…its lane starts in a red phase with the plan's test runner" 'red true' "$(print -r -- "$A" | jq -r '"\(.phase) \(.command|contains("--test-runner"))"')"
rt reset_lane "{\"run_id\":\"$RB\",\"lane_id\":\"L-1\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$RB\",\"outcome\":\"aborted\"}" >/dev/null

print "== pins acquired by hand-over need a red phase even after reset_lane (the recipient continues a branch) =="
RR2=$(redrun rr2); BASE=$(git -C $T/rr2 rev-parse HEAD)
route $RR2 T-2 >/dev/null; A=$(assign $RR2 T-2)
checkeq "T-2 has no pins: its lane is green" 'null' "$(print -r -- "$A" | jq -r '.phase')"
jq -n --arg b "$BASE" '{iter:1,phase:"green",executor_exit:0,committed:true,base_sha:$b,head_sha:"g1",setup:[],diff_base:$b,
  checks:[{ac:"AC-2",cmd:"sh tests/test_mul.sh",exit:1,timed_out:false,log:"/dev/null"}],all_passed:false,
  changed_files:[{status:"A",path:"src/mul.py"}],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:[]}}' > $(od "$A")/result.json
record $RR2 L-1 >/dev/null
check "T-1's pins cannot move into a lane that is mid-flight" 'reset_lane L-1 first' "$(rt resolve_task "{\"run_id\":\"$RR2\",\"task_id\":\"T-1\",\"resolution\":\"superseded_by\",\"by_task\":\"T-2\",\"reason\":\"folded in\"}")"
rt reset_lane "{\"run_id\":\"$RR2\",\"lane_id\":\"L-1\"}" >/dev/null
rt resolve_task "{\"run_id\":\"$RR2\",\"task_id\":\"T-1\",\"resolution\":\"superseded_by\",\"by_task\":\"T-2\",\"reason\":\"folded in\"}" >/dev/null
route $RR2 T-2 >/dev/null; A=$(assign $RR2 T-2)
checkeq "after the reset and the transfer the next lane runs the red phase for the acquired pins, whatever branch the task left" 'red' "$(print -r -- "$A" | jq -r '.phase')"
rt reset_lane "{\"run_id\":\"$RR2\",\"lane_id\":\"L-2\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$RR2\",\"outcome\":\"aborted\"}" >/dev/null

print "== one function decides the pins: explicit pins plus owned findings, for every owner and every source =="
# (a) a bundle that holds a plan pin (handed over) and a gate finding proves both red
RU=$(redrun ru '{}' '' '## Test runner

Run one test file with `sh {files}`.'); BASE=$(git -C $T/ru rev-parse HEAD)
GRU=$T/ru-gate; mkdir -p $GRU
GRUID=$(rt create_run "{\"name\":\"spec-ralph-gate-ru\",\"mode\":\"combo\",\"lanes\":[{\"lane\":\"codex\",\"role\":\"verify\"},{\"lane\":\"grok\",\"role\":\"attack\"}],\"base_dir\":\"$GRU\"}" | jq -r .run_id)
rt ledger_add "{\"run_id\":\"$GRUID\",\"severity\":\"MAJOR\",\"description\":\"docs.md does not mention mul\",\"lane\":\"codex\",\"repro\":\"grep -c mul docs.md\"}" >/dev/null
jq --arg g "$GRUID" '.gate_run_id=$g' $T/ru/.spec-ralph/tracker.json > $T/ru.tmp && mv $T/ru.tmp $T/ru/.spec-ralph/tracker.json
BT=$(rt route_wave "{\"run_id\":\"$RU\",\"candidates\":[{\"new\":{\"title\":\"Document mul\",\"ac_refs\":[\"AC-5\"],\"rationale\":\"describe mul in docs.md\",\"covers_findings\":[\"F-001\"]}}]}" | jq -r '.picked[0]')
rt resolve_task "{\"run_id\":\"$RU\",\"task_id\":\"T-1\",\"resolution\":\"superseded_by\",\"by_task\":\"$BT\",\"reason\":\"the bundle takes it\"}" >/dev/null
checkeq "the bundle's pins: the plan pins it took over and its finding" '["P-1.1","P-1.2","F-001"]' "$(status $RU | jq -c --arg t "$BT" '.tasks[]|select(.id==$t)|.pins')"
A=$(assign $RU $BT)
check "…and its red command covers all of them" "'--pins' '[\"P-1.1\",\"P-1.2\",\"F-001\"]'" "$(print -r -- "$A" | jq -r .command)"
rt reset_lane "{\"run_id\":\"$RU\",\"lane_id\":\"L-1\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$RU\",\"outcome\":\"aborted\"}" >/dev/null
# (b) a plan task that receives a gate finding's task starts red for it when the plan has a test runner
RV=$(redrun rv '{}' '' '## Test runner

Run one test file with `sh {files}`.'); BASE=$(git -C $T/rv rev-parse HEAD); gftask $T/rv
rt resolve_task "{\"run_id\":\"$RV\",\"task_id\":\"T-6\",\"resolution\":\"superseded_by\",\"by_task\":\"T-2\",\"reason\":\"T-2 fixes docs too\"}" >/dev/null
checkeq "a plan task that took the finding over has it as a pin" '["F-001"]' "$(status $RV | jq -c '.tasks[]|select(.id=="T-2")|.pins')"
route $RV T-2 >/dev/null
checkeq "…and its lane starts in a red phase with the runner" 'red true' "$(assign $RV T-2 | jq -r '"\(.phase) \(.command|contains("--test-runner"))"')"
rt reset_lane "{\"run_id\":\"$RV\",\"lane_id\":\"L-1\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$RV\",\"outcome\":\"aborted\"}" >/dev/null

print "== a done task that acquires a finding after its red evidence landed proves the finding red; its old pins stay proven =="
RE=$(redrun re '{}' '' '## Test runner

Run one test file with `sh {files}`.'); BASE=$(git -C $T/re rev-parse HEAD)
gored $RE red1
greenres $(od "$A") 2 g1 1; record $RE L-1 >/dev/null   # a failing green iteration: the lane waits for the next one
rt reset_lane "{\"run_id\":\"$RE\",\"lane_id\":\"L-1\"}" >/dev/null
# T-1's red tests (P-1.1, P-1.2) are on the base; the gate then reopens it with F-001 (no branch left to continue)
jq '(.lanes[0].merged)=true | (.tasks[]|select(.id=="T-1")) |= (del(.last_branch) | .finding_id="F-001" | .finding_ids=["F-001"])' $T/re/.spec-ralph/tracker.json > $T/re.tmp && mv $T/re.tmp $T/re/.spec-ralph/tracker.json
checkeq "the task's pins: its plan pins and the finding" '["P-1.1","P-1.2","F-001"]' "$(status $RE | jq -c '.tasks[]|select(.id=="T-1")|.pins')"
route $RE T-1 >/dev/null; A=$(assign $RE T-1)
checkeq "the red tests of L-1 do not cover F-001: the lane is red, for the finding alone" "red true" "$(print -r -- "$A" | jq -r '"\(.phase) \(.command|contains("'"'"'--pins'"'"' '"'"'[\"F-001\"]'"'"'"))"')"
rt reset_lane "{\"run_id\":\"$RE\",\"lane_id\":\"L-2\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$RE\",\"outcome\":\"aborted\"}" >/dev/null

print "== red_first off (the default): a plan with pins and a test runner runs green-only =="
mkrepo $T/off; mkpinplan $T/plans/off.plan.md "" '## Test runner

Run one test file with `sh {files}`.'
print -r -- '- **AC-1**: add returns the sum of two numbers and rejects anything else' > $T/plans/off.md
OFF=$(rt create_impl_run "$(jq -nc --arg p $T/plans/off.plan.md --arg r $T/off --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe,setup_cmds:[]}')" | jq -r .run_id); BASE=$(git -C $T/off rev-parse HEAD); gftask $T/off
checkeq "the run says red_first is off" 'false' "$(TJ $T/off '.red_first')"
checkeq "the plan's pins are still parsed and kept on the task and the AC" '["P-1.1","P-1.2"] ["P-1.1","P-1.2"]' "$(TJ $T/off '[.tasks[]|select(.id=="T-1")|.pins|map(.id)|tojson][0]') $(TJ $T/off '[.acs[]|select(.ac=="AC-1")|.pins|map(.id)|tojson][0]')"
route $OFF T-1 T-6 >/dev/null
A=$(assign $OFF T-1); A6=$(assign $OFF T-6)
checkeq "a task with pins: green lane, no phase, no red command" 'false false' "$(print -r -- "$A" | jq -r 'has("phase")') $(print -r -- "$A" | jq -r '.command|contains("--phase")')"
checkeq "a gate-finding task with a test runner configured: green too, no --test-runner" 'false false' "$(print -r -- "$A6" | jq -r 'has("phase")') $(print -r -- "$A6" | jq -r '.command|contains("--test-runner")')"
checkeq "no lane carries a phase, a red record or a red_skipped note" '[false,false,false,false,false,false]' "$(TJ $T/off '[.lanes[]|(has("phase"),has("red"),has("red_skipped"))]|tojson')"
checkeq "the board shows no pins for the task" 'false' "$(status $OFF | jq -r '.tasks[]|select(.id=="T-1")|has("pins")')"
greenres $(od "$A") 1 o1 0 '.changed_files=[{status:"A",path:"src/add.py"}]'; OUT=$(record $OFF L-1)
checkeq "a passing green iteration goes to the final attestation: no red review, nothing frozen" 'attesting' "$(print -r -- "$OUT" | jq -r .lane_status)"
checkeq "…the attester is asked for the task, not for a red review" 'attest' "$(rt assign_lane_attest "{\"run_id\":\"$OFF\",\"lane_id\":\"L-1\"}" | jq -r '.kind // "attest"')"
rt close_impl_run "{\"run_id\":\"$OFF\",\"outcome\":\"aborted\"}" >/dev/null

print "== a lane reset before its red review finished proved nothing: the next lane resumes the red phase, never green =="
# (a) reset while the red review is pending
GA=$(redrun ga); BASE=$(git -C $T/ga rev-parse HEAD)
route $GA T-1 >/dev/null
A=$(assign $GA T-1); redres $(od "$A") 1 red1; record $GA L-1 >/dev/null
rt reset_lane "{\"run_id\":\"$GA\",\"lane_id\":\"L-1\"}" >/dev/null
A=$(assign $GA T-1)
check "red prompt accepts Rust comment tags" "canonical ID in the comment" "$(pf "$A")"
checkeq "an unreviewed red record is no evidence: the next lane is red and starts from the red commit" 'L-2 red 1 red1 L-1' "$(print -r -- "$A" | jq -r '"\(.lane_id) \(.phase) \(.red_iteration) \(.start_from) \(.red_resumed)"')"
checkeq "…with no inherited red record" 'false' "$(TJ $T/ga '.lanes[1]|has("red")')"
check "the red prompt says the earlier tests are in the worktree" '## Tests already in this worktree (from lane L-1)' "$(pf "$A")"
redres $(od "$A") 1 red1; OUT=$(record $GA L-2)
checkeq "the resumed red iteration is judged like any other and goes to the red review" 'true attesting' "$(print -r -- "$OUT" | jq -r '"\(.red_ok) \(.lane_status)"')"
attest $GA L-2 'RED P-1.1: OK — asserts the sum
RED P-1.2: OK — asserts the error
RED-VERDICT: OK' >/dev/null
checkeq "after the review the lane is green on the reviewed record" 'green OK L-1' "$(assign $GA T-1 | jq -r .phase) $(TJ $T/ga '.lanes[1].red|"\(.review) \(.resumed_from)"')"
rt reset_lane "{\"run_id\":\"$GA\",\"lane_id\":\"L-2\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$GA\",\"outcome\":\"aborted\"}" >/dev/null
# (b) reset after a WEAK review that still asked for another red iteration
GB=$(redrun gb); BASE=$(git -C $T/gb rev-parse HEAD)
route $GB T-1 >/dev/null
A=$(assign $GB T-1); redres $(od "$A") 1 red1; record $GB L-1 >/dev/null
attest $GB L-1 'RED P-1.1: OK — fine
RED P-1.2: WEAK — it only checks that add is defined
RED-VERDICT: WEAK' >/dev/null
rt reset_lane "{\"run_id\":\"$GB\",\"lane_id\":\"L-1\"}" >/dev/null
A=$(assign $GB T-1)
checkeq "a WEAK review with a red iteration left is no evidence: the next lane is red, from the red commit" 'L-2 red 1 red1' "$(print -r -- "$A" | jq -r '"\(.lane_id) \(.phase) \(.red_iteration) \(.start_from)"')"
check "…and its prompt carries the reviewer's lines" '- P-1.2: WEAK — it only checks that add is defined' "$(pf "$A")"
rt reset_lane "{\"run_id\":\"$GB\",\"lane_id\":\"L-2\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$GB\",\"outcome\":\"aborted\"}" >/dev/null

print "== a red lane leaves the task's branch: pins proven only on that branch are proven again =="
GC=$(redrun gc '{}' '' '## Test runner

Run one test file with `sh {files}`.'); BASE=$(git -C $T/gc rev-parse HEAD)
gored $GC red1
greenres $(od "$A") 2 g1 1; record $GC L-1 >/dev/null
rt reset_lane "{\"run_id\":\"$GC\",\"lane_id\":\"L-1\"}" >/dev/null
# P-1.1 and P-1.2 are reviewed on the unmerged branch of L-1 only; the task then acquires F-001
jq '(.tasks[]|select(.id=="T-1")) |= (.finding_id="F-001" | .finding_ids=["F-001"])' $T/gc/.spec-ralph/tracker.json > $T/gc.tmp && mv $T/gc.tmp $T/gc/.spec-ralph/tracker.json
A=$(assign $GC T-1)
checkeq "the lane starts red from the wave base" "L-2 red $BASE" "$(print -r -- "$A" | jq -r '"\(.lane_id) \(.phase) \(.start_from)"')"
check "…for every pin whose tests are not on that base, not for the new one alone" "'--pins' '[\"P-1.1\",\"P-1.2\",\"F-001\"]'" "$(print -r -- "$A" | jq -r .command)"
checkeq "…so the lane records no narrowed pin list" 'false' "$(TJ $T/gc '.lanes[1]|has("red_pins")')"
rt reset_lane "{\"run_id\":\"$GC\",\"lane_id\":\"L-2\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$GC\",\"outcome\":\"aborted\"}" >/dev/null

print "== a red phase for later-acquired pins asks only their checks to fail; satisfied acceptance checks stay =="
GD=$(redrun gd '{}' '' '## Test runner

Run one test file with `sh {files}`.'); BASE=$(git -C $T/gd rev-parse HEAD)
gored $GD red1
greenres $(od "$A") 2 g1 1; record $GD L-1 >/dev/null
rt reset_lane "{\"run_id\":\"$GD\",\"lane_id\":\"L-1\"}" >/dev/null
jq '(.lanes[0].merged)=true | (.tasks[]|select(.id=="T-1")) |= (del(.last_branch) | .finding_id="F-001" | .finding_ids=["F-001"])' $T/gd/.spec-ralph/tracker.json > $T/gd.tmp && mv $T/gd.tmp $T/gd/.spec-ralph/tracker.json
A=$(assign $GD T-1)
checkeq "the lane is red for the finding alone" '["F-001"]' "$(print -r -- "$A" | jq -c .red_pins)"
P=$(pf "$A")
check "red prompt: the satisfied check is listed as not part of this red phase" '## Checks that already pass (not part of this red phase)' "$P"
gdres() { # gdres <out_dir> <run number> <checks json>
  jq -n --argjson i $2 --arg b "$BASE" --argjson c "$3" '{iter:$i,phase:"red",executor_exit:0,committed:true,base_sha:$b,head_sha:"d\($i)",setup:[],diff_base:$b,checks:$c,all_passed:false,
    changed_files:[{status:"A",path:"tests/test_f001.sh"}],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:["tests/test_f001.sh"]},pins_found:{"F-001":["tests/test_f001.sh"]}}' > $1/result.json
}
AC1='{"ac":"AC-1","cmd":"sh tests/test_add.sh","exit":0,"timed_out":false,"log":"/dev/null","red_valid":false,"red_reason":"it passes (exit 0)"}'
gdres $(od "$A") 1 "[$AC1]"; OUT=$(record $GD L-2)
checkeq "only the satisfied check ran: nothing proved the new pin, which is not a valid red" 'false ["no-check"]' "$(print -r -- "$OUT" | jq -r '"\(.red_ok) \(.failing|map(.rule)|tojson)"')"
A=$(assign $GD T-1)
gdres $(od "$A") 2 "[$AC1,{\"ac\":null,\"cmd\":\"sh tests/test_f001.sh\",\"red_runner\":true,\"exit\":1,\"timed_out\":false,\"log\":\"/dev/null\",\"red_valid\":true,\"red_reason\":\"fails on a test failure (exit 1)\"}]"; OUT=$(record $GD L-2)
checkeq "the runner check fails on the new test and AC-1 passes: a valid red" 'true attesting []' "$(print -r -- "$OUT" | jq -r '"\(.red_ok) \(.lane_status) \(.failing|tojson)"')"
checkeq "…the passing check is recorded as exempt" 'AC-1:true,null:false' "$(TJ $T/gd '.lanes[1].red.checks|map("\(.ac):\(.exempt // false)")|join(",")')"
AT=$(rt assign_lane_attest "{\"run_id\":\"$GD\",\"lane_id\":\"L-2\"}")
checknot "…and is not shown to the red reviewer as an observed failure" 'AC-1: `sh tests/test_add.sh` -> exit 0' "$(cat "$(print -r -- "$AT" | jq -r .prompt_file)")"
rt reset_lane "{\"run_id\":\"$GD\",\"lane_id\":\"L-2\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$GD\",\"outcome\":\"aborted\"}" >/dev/null
# a lane that proves every pin still needs every check to fail
GE=$(redrun ge); BASE=$(git -C $T/ge rev-parse HEAD)
route $GE T-1 >/dev/null; A=$(assign $GE T-1)
redres $(od "$A") 1 e1 '.checks[0] |= (.exit=0 | .red_valid=false | .red_reason="it passes (exit 0)")'; OUT=$(record $GE L-1)
checkeq "a full red phase: a passing check is still refused" 'false ["check-passes"]' "$(print -r -- "$OUT" | jq -r '"\(.red_ok) \(.failing|map(.rule)|tojson)"')"
rt reset_lane "{\"run_id\":\"$GE\",\"lane_id\":\"L-1\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$GE\",\"outcome\":\"aborted\"}" >/dev/null

print "== a merge-conflict task runs no red phase, so it takes no pin without reviewed red tests on the base =="
cftask() { jq '.task_seq=6 | .tasks += [{id:"T-6",title:"Resolve the merge conflict of T-2",plan_step:null,step_text:"Merge the branch and resolve the conflict.",depends_on:[],ac_refs:[],local_checks:[],attest_only:true,status:"pending",source:"merge-conflict",conflict_branch:"spec-ralph/x/T-2-l9",history:[]}]' $1/.spec-ralph/tracker.json > $1.tmp && mv $1.tmp $1/.spec-ralph/tracker.json; }
GF=$(redrun gf); BASE=$(git -C $T/gf rev-parse HEAD); cftask $T/gf
OUT=$(rt resolve_task "{\"run_id\":\"$GF\",\"task_id\":\"T-1\",\"resolution\":\"superseded_by\",\"by_task\":\"T-6\",\"reason\":\"fold it into the repair\"}")
check "handing unproven pins to a conflict repair is refused" 'T-1 holds pins P-1.1, P-1.2 with no reviewed red tests on the base, and T-6 resolves a merge conflict' "$OUT"
checkeq "…and nothing moved" '["P-1.1","P-1.2"] pending' "$(TJ $T/gf '.tasks[0]|"\(.pins|map(.id)|tojson) \(.status)"')"
# a tracker that already holds such a hand-over (written before the refusal): the lane is refused, not started green
jq '(.tasks[]|select(.id=="T-6")) |= (.pins=[{id:"P-2.1",ac:"AC-2",text:"mul(2, 3) returns 6"}] | .pin_from={"P-2.1":"T-2"})' $T/gf/.spec-ralph/tracker.json > $T/gf.tmp && mv $T/gf.tmp $T/gf/.spec-ralph/tracker.json
route $GF T-6 >/dev/null
OUT=$(assign $GF T-6)
check "a conflict lane whose task holds an unproven pin is not started" 'T-6 resolves a merge conflict, and a conflict lane runs no red phase, but its pins P-2.1 have no reviewed red tests on the wave base' "$OUT"
checkeq "…no lane was created" '0' "$(TJ $T/gf '.lanes|length')"
rt close_impl_run "{\"run_id\":\"$GF\",\"outcome\":\"aborted\"}" >/dev/null

print "== executor timeout, saved disputes and operator guidance =="
REC=$(redrun recovery '{"executor_timeout_sec":3600}'); BASE=$(git -C $T/recovery rev-parse HEAD)
checkeq "create stores and returns the configured executor budget" '3600 3600' "$(TJ $T/recovery '.executor_timeout_sec') $(jq -r .executor_timeout_sec $T/create.out)"
for invalid in '0' '-1' '1.5' '86401' '"slow"'; do
  BAD=$(rt create_impl_run "$(jq -nc --arg p $T/plans/recovery.plan.md --arg r $T/recovery --arg pe "$PATHENV" --argjson budget "$invalid" '{plan_path:$p,repo:$r,path_env:$pe,executor_timeout_sec:$budget}')")
  check "invalid executor budget $invalid is refused" 'executor_timeout_sec' "$BAD"
done
route $REC T-1 >/dev/null
BAD=$(rt assign_lane_iteration "$(jq -nc --arg r $REC '{run_id:$r,task_id:"T-1",operator_note:("x"*8001)}')")
check "an oversized operator note is refused" 'operator_note' "$BAD"
checkeq "a rejected note creates no lane" 0 "$(TJ $T/recovery '.lane_seq')"
A=$(rt assign_lane_iteration "$(jq -nc --arg r $REC '{run_id:$r,task_id:"T-1",operator_note:"Use canonical IDs in attached Rust comments."}')")
check "the configured budget reaches the red runner" "'--executor-timeout-sec' '3600'" "$(print -r -- "$A" | jq -r .command)"
check "operator guidance is in the generated executor prompt" 'Use canonical IDs in attached Rust comments.' "$(pf "$A")"
checkeq "operator guidance is persisted with its iteration" '1 Use canonical IDs in attached Rust comments.' "$(TJ $T/recovery '.lanes[0].operator_notes[0]|"\(.iter) \(.text)"')"
redres $(od "$A") 1 red1 '.executor_exit=124 | .executor_timed_out=true'; OUT=$(record $REC L-1)
checkeq "a red timeout is retained even when the red checks are valid" 'true true' "$(print -r -- "$OUT" | jq -r .executor_timed_out) $(TJ $T/recovery '.lanes[0].history[-1].executor_timed_out')"
attest $REC L-1 'RED P-1.1: OK — sum is checked
RED P-1.2: OK — error is checked
RED-VERDICT: OK' >/dev/null
ATP=$(cat "$(jq -r .prompt_file $T/attest.out)")
check "the red reviewer sees operator guidance" 'Use canonical IDs in attached Rust comments.' "$ATP"
check "the red reviewer sees the timeout" 'Executor timed out in iteration 1' "$ATP"
A=$(rt assign_lane_iteration "$(jq -nc --arg r $REC '{run_id:$r,task_id:"T-1",operator_note:"Keep the plan-required guard edit and raise a dispute if needed."}')")
check "the green prompt explains the durable dispute file" 'SPEC_RALPH_DISPUTES_FILE' "$(pf "$A")"
check "the green runner knows which pins the sidecar may dispute" "'--pins' '[\"P-1.1\",\"P-1.2\"]'" "$(print -r -- "$A" | jq -r .command)"
greenres $(od "$A") 2 g2 1 '.executor_exit=124 | .executor_timed_out=true | .red_tests_changed=[] | .disputes=[{pin:"P-1.2",reason:"the spec requires a different error",source:"sidecar"}]'; OUT=$(record $REC L-1)
checkeq "a saved dispute after timeout goes to independent review" 'true attesting sidecar' "$(print -r -- "$OUT" | jq -r '"\(.executor_timed_out) \(.lane_status) \(.disputes[0].source)"')"
checkeq "the status board exposes recorded notes and timeout" '2 true 3600' "$(status $REC | jq -r '"\(.lanes[0].operator_notes|length) \(.lanes[0].executor_timed_out) \(.executor_timeout_sec)"')"
attest $REC L-1 'DISPUTE P-1.2: NEEDS-CORRECTION — spec requires that error' >/dev/null
ATP=$(cat "$(jq -r .prompt_file $T/attest.out)")
checkeq "the dispute ruling retains the saved-dispute source" sidecar "$(TJ $T/recovery '.lanes[0].red.disputes[0].source')"
check "the dispute reviewer sees the source" '(source: sidecar)' "$ATP"
check "the dispute reviewer sees both guidance and timeout" 'Keep the plan-required guard edit' "$ATP"
check "the green timeout is shown to the dispute reviewer" 'Executor timed out in iteration 2' "$ATP"
A=$(assign $REC T-1)
checknot "guidance applies only to its assignment, not the next executor prompt" 'Keep the plan-required guard edit' "$(pf "$A")"
greenres $(od "$A") 3 g3 0 '.red_tests_changed=[] | .disputes=[]'; record $REC L-1 >/dev/null
attest $REC L-1 'ATTEST T-1: FIXED — behavior and tests pass' >/dev/null
ATP=$(cat "$(jq -r .prompt_file $T/attest.out)")
check "the final attester still sees earlier operator notes" 'Keep the plan-required guard edit' "$ATP"
rt close_impl_run "{\"run_id\":\"$REC\",\"outcome\":\"aborted\"}" >/dev/null
REP=$(cat $T/recovery/.spec-ralph/report.md)
check "the report preserves operator guidance" 'Use canonical IDs in attached Rust comments.' "$REP"
check "the report preserves the timeout" 'Executor timed out in iteration 2' "$REP"
# Existing runs without a budget retain the old default.
LEG=$(redrun legacytime); route $LEG T-1 >/dev/null
jq 'del(.executor_timeout_sec)' $T/legacytime/.spec-ralph/tracker.json > $T/legacytime.tmp && mv $T/legacytime.tmp $T/legacytime/.spec-ralph/tracker.json
A=$(assign $LEG T-1)
check "an older run uses the 1800s budget" "'--executor-timeout-sec' '1800'" "$(print -r -- "$A" | jq -r .command)"
rt close_impl_run "{\"run_id\":\"$LEG\",\"outcome\":\"aborted\"}" >/dev/null

#### END OF SECTIONS
#### FOOTER
check "stderr clean" "0" "$(grep -vc '^$' $T/stderr.log 2>/dev/null || echo 0)"
print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
