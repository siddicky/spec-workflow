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


# ---- helpers for the lane flow -------------------------------------------------------------------------------
redrun() { # redrun <name> [extra create args] [pins body] [extra plan sections] -> run id; repo is $T/<name>
  mkrepo $T/$1; mkpinplan $T/plans/$1.plan.md "${3:-}" "${4:-}"
  print -r -- '- **AC-1**: add returns the sum of two numbers and rejects anything else' > $T/plans/$1.md
  create $T/$1 $T/plans/$1.plan.md "${2:-{\}}"
}
route() { rt route_wave "$(jq -nc --arg r $1 '{run_id:$r,candidates:($ARGS.positional|map({task_id:.}))}' --args "${@:2}")"; }
attest() { # attest <run> <lane> <attester output> -> the record_lane_attest result (the prompt file is in $ATP)
  local at; at=$(rt assign_lane_attest "{\"run_id\":\"$1\",\"lane_id\":\"$2\"}")
  ATP=$(print -r -- "$at" | jq -r '.prompt_file // empty'); print -r -- "$at" > $T/attest.out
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

print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
