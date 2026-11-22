#!/bin/zsh
# v1.7 contract test: spec-ralph implementation runs (impl.mjs) — create/resume/refusals, plan parsing
# (P7 checks, P13 local vs merge checks), rule-based routing (Depends on / Files), lane iteration + attestation
# ordering at the cap, wave merge -> conflict/verification tasks, the persistent gate run (crash-safe
# adoption, two-wave consensus gate), close rules, kind guards, and the lane QA harness.
# Hand-written result.json files stand in for lane-iter / wave-merge / the attester (test-runners.sh covers
# the real runners). Usage: zsh test-impl.sh      (lives OUTSIDE $T — the script wipes $T)
set -u
TD=${RT_TD:-${0:A:h}}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
SERVER=$TD/../server
T=$(cd /tmp && pwd -P)/rt-impl   # real path: the tracker records realpaths
rm -rf $T && mkdir -p $T/srv $T/state $T/plans
cp $SERVER/review-tracker.mjs $SERVER/jev.mjs $SERVER/impl.mjs $SERVER/prompts.mjs $SERVER/jev-integrity.mjs $SERVER/test-paths.mjs $SERVER/gate-model.mjs $SERVER/workspace.mjs $SERVER/ports.mjs $SERVER/experiment.mjs $SERVER/ready-time.mjs $SERVER/orchestration.mjs $SERVER/orbstack.mjs $T/srv/ && ln -s $SERVER/node_modules $T/srv/node_modules
export REVIEW_TRACKER_JEV_FAKE=1 REVIEW_TRACKER_STATE_DIR=$T/state REVIEW_TRACKER_COMPANION_ROOT=$TD/../companions SPEC_RALPH_SERVER_ROOT=$TD/..
unset SPEC_RALPH_EXECUTOR_CMD
PATHENV="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

source $TD/rt-persist.zsh
rt_start $T/srv/review-tracker.mjs $T/stderr.log
trap rt_stop EXIT
pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:700}"; fi }
checknot() { if [[ "$3" != *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  must NOT contain: $2\n  got: ${3:0:700}"; fi }
runs() { rt list_runs '{}' | jq '.runs|length'; }

mkrepo() { # mkrepo <dir>
  rm -rf $1 && mkdir -p $1 && git -C $1 init -q -b main && git -C $1 config user.email t@t && git -C $1 config user.name t
  print x > $1/README.md; git -C $1 add -A; git -C $1 commit -qm init
}
mkplan() { # mkplan <file> <status line text> [ac-table-file-body]
  local body=${3:-}
  [[ -z $body ]] && body='| AC-1 | 1 | `test -f add.py` |
| AC-2 | 2 | `! grep -q TODO mul.py` |
| AC-3 | 3, 5 | `test -f cli.py` and prose |
| AC-4 | 5.3–5.6 | `test -f wire.py` |'
  cat > $1 <<EOF
# toy plan
> Status: $2

## Steps

1. **Write add.** Create add.py with add().
   - sub-step
2. **Write mul.** Create mul.py with mul().
3. **Write cli.** Create cli.py.
4. **Write docs.** Describe the project in docs.md.
5. **Wire it up.**
   1. 5.3 wire add and mul.

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
$body

## Verification

- \`test -f README.md\` exists.
- Prose only bullet, no command.
EOF
}
J() { jq -r "$1"; }
newrun() { # newrun <repo dir> <plan name> [extra create args as json object fragment] -> prints run id (sets RAW)
  mkrepo $1; mkplan $T/plans/$2.plan.md "APPROVED by user on 2026-10-31"
  RAW=$(rt create_impl_run "$(jq -nc --arg p $T/plans/$2.plan.md --arg r $1 --arg pe "$PATHENV" --argjson x "${3:-{\}}" '{plan_path:$p,repo:$r,path_env:$pe} + $x')")
  print -r -- "$RAW" | jq -r '.run_id // empty'
}
waveinfo() { rt impl_status "{\"run_id\":\"$1\"}"; }

print "== identity =="
INIT=$( ( printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}'; sleep 0.2; printf '%s\n' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'; sleep 0.3 ) | "$NODE" $T/srv/review-tracker.mjs 2>>$T/stderr.log | jq -c 'if .id==1 then .result.serverInfo.version else ([.result.tools[].name]|map(select(test("^(create_impl_run|route_wave|assign_lane_iteration|record_lane_iteration|assign_lane_attest|record_lane_attest|assign_wave_merge|record_wave_merge|open_wave_gate|record_wave_gate|close_impl_run|impl_status|reset_lane|resolve_task)$")))|length) end' | tr '\n' ' ')
check "version 1.17.0 and all 14 impl tools listed" '"1.17.0" 14' "$INIT"

print "== create_impl_run refusals leave nothing behind (AC-1) =="
R1=$T/r1; mkrepo $R1; BEFORE=$(runs)
mkplan $T/plans/unapproved.plan.md "DRAFT"
check "unapproved plan refused" 'not "APPROVED by user"' "$(rt create_impl_run "$(jq -nc --arg p $T/plans/unapproved.plan.md --arg r $R1 --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')")"
mkplan $T/plans/dirty.plan.md "APPROVED by user on 2026-10-31"
print dirt >> $R1/README.md
check "dirty tracked file refused" 'working tree is dirty' "$(rt create_impl_run "$(jq -nc --arg p $T/plans/dirty.plan.md --arg r $R1 --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')")"
git -C $R1 checkout -q README.md
print untracked > $R1/untracked.txt
mkplan $T/plans/nocheck.plan.md "APPROVED by user on 2026-10-31" '| AC-1 | 1 | prose only, no command |
| AC-2 | 2 | `/spec-ralplan` and `close_run` and `notes.md` |'
OUT=$(rt create_impl_run "$(jq -nc --arg p $T/plans/nocheck.plan.md --arg r $R1 --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')")
check "untracked files do not count as dirt; AC without a runnable check is refused" 'AC-1: no runnable check' "$OUT"
mkplan $T/plans/leftover.plan.md "APPROVED by user on 2026-10-31"
git -C $R1 worktree add -q -b spec-ralph/leftover-deadbeef/T-1-l1 $R1/lw >/dev/null 2>&1
OUT=$(rt create_impl_run "$(jq -nc --arg p $T/plans/leftover.plan.md --arg r $R1 --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')")
check "leftover worktree from a closed run refused with the remove command" 'worktree remove --force' "$OUT"
check "refusals created no run" "$BEFORE" "$(runs)"
check "refusals created no .spec-ralph dir" "no" "$([[ -e $R1/.spec-ralph ]] && echo yes || echo no)"

print "== P7: a check resolves under the user's login PATH, not the server's =="
R2=$T/r2; mkrepo $R2
mkplan $T/plans/uvplan.plan.md "APPROVED by user on 2026-10-31" '| AC-1 | 1 | `uv run pytest -q tests/test_add.py` |
| AC-2 | 2 | `! grep -q x mul.py` |
| AC-3 | 3 | `test -f cli.py` |
| AC-4 | 5 | `test -f wire.py` |'
OUT=$(rt create_impl_run "$(jq -nc --arg p $T/plans/uvplan.plan.md --arg r $R2 '{plan_path:$p,repo:$r,path_env:"/usr/bin:/bin"}')")
check "uv does not resolve on a bare /usr/bin:/bin" 'AC-1: no runnable check' "$OUT"
OUT=$(rt create_impl_run "$(jq -nc --arg p $T/plans/uvplan.plan.md --arg r $R2 --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')")
check "uv resolves once ~/.local/bin is on path_env" '"run_id": "i-' "$OUT"
check "a leading ! is accepted and kept in the command" '! grep -q x mul.py' "$OUT"
RID2=$(print -r -- "$OUT" | jq -r .run_id)
rt close_impl_run "{\"run_id\":\"$RID2\",\"outcome\":\"aborted\",\"reason\":\"test\"}" >/dev/null

print "== plan layouts from /spec-ralplan: ### Step headings, numbered Verification, 'AC-n text' cells =="
R3=$T/r3; mkrepo $R3
cat > $T/plans/heading.plan.md <<'PLANEOF'
# heading layout
> Status: APPROVED by user on 2026-10-31

## Steps

### Step 1: `add.py` + tests
- Create add.py.
1. a numbered item inside the step is content, not a new step

### Step 2: `mul.py` + tests
- Create mul.py.

## AC trace table

| Spec AC | Delivering step | How verified |
|---|---|---|
| AC-1 `add` returns the sum | Step 1; re-checked in Step 2 | `test -f add.py`, then `grep -q x add.py` |
| AC-2 `mul` returns the product | Step 2 | `test -f mul.py` |

## Verification
1. After step 1: `test -f add.py` passes.
2. Final: `test -f mul.py` and `test -f add.py`.
PLANEOF
OUT=$(rt create_impl_run "$(jq -nc --arg p $T/plans/heading.plan.md --arg r $R3 --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe,setup_cmds:[]}')")
check "heading-style steps parse as two tasks (a numbered item inside is content)" '"T-2"' "$OUT"
checknot "no phantom third task" '"T-3"' "$OUT"
check "'AC-n text' cells yield the AC id" '"ac": "AC-2"' "$OUT"
check "an AC spanning 'Step 1; re-checked in Step 2' is a merge check" '"ac": "AC-1"' "$(print -r -- "$OUT" | jq '.merge_checks')"
check "numbered Verification items become commands" 'test -f add.py' "$(print -r -- "$OUT" | jq -c '.verification')"
rt close_impl_run "{\"run_id\":\"$(print -r -- "$OUT" | jq -r .run_id)\",\"outcome\":\"aborted\"}" >/dev/null

print "== happy-path create: state shape (AC-4), P13 parsing, QA harness defaults =="
R=$T/repo; mkrepo $R
print '[project]\nname = "toy"\nversion = "0.0.1"\n' > $R/pyproject.toml; git -C $R add -A; git -C $R commit -qm pyproject
mkplan $T/plans/toy.plan.md "APPROVED by user on 2026-10-31"
CREATE=$(jq -nc --arg p $T/plans/toy.plan.md --arg r $R --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')
OUT=$(rt create_impl_run "$CREATE")
OUT0=$OUT
RID=$(print -r -- "$OUT" | jq -r .run_id)
check "run created" "i-" "$RID"
TJ() { jq -r "$1" $R/.spec-ralph/tracker.json; }
check "kind implement, integration branch spec-ralph/<slug>-<run8>/integration" "spec-ralph/toy-${RID:2:8}/integration" "$(TJ .integration_branch)"
check "5 tasks, one per top-level step" "5" "$(TJ '.tasks|length')"
check "AC delivered by one step is that task's local check" "test -f add.py" "$(TJ '.tasks[0].local_checks[0].cmd')"
check "an AC delivered by two steps becomes a merge check" "AC-3" "$(TJ '.merge_checks|map(.ac)|join(",")')"
check "a step with no local checks is attest-only" "true" "$(TJ '.tasks[3].attest_only')"
check "Verification bullet with a command is kept, prose bullet skipped" "test -f README.md" "$(TJ '.verification|map(.cmd)|join(",")')"
check "exclude entry added locally" ".spec-ralph/" "$(cat $R/.git/info/exclude)"
check "setup detected from pyproject (uv sync)" '"uv sync"' "$OUT"

print "== resume and kind guards =="
OUT=$(rt create_impl_run "$CREATE")
check "same repo+plan+sha resumes the same run" "\"resumed\": true" "$OUT"
cp $T/plans/toy.plan.md $T/plans/toy.plan.md.bak; print "<!-- changed -->" >> $T/plans/toy.plan.md
check "a changed plan hash is refused while the run is open" 'different plan or plan hash' "$(rt create_impl_run "$CREATE")"
mv $T/plans/toy.plan.md.bak $T/plans/toy.plan.md
TBEFORE=$(shasum $R/.spec-ralph/tracker.json)
OUT=$(rt create_impl_run "$(print -r -- "$CREATE" | jq -c '. + {runtime:{}, unattended:true}')")
check "a legacy run cannot resume as an OrbStack run" 'legacy run cannot resume as an OrbStack run' "$OUT"
check "the refused resume leaves tracker.json untouched" "$TBEFORE" "$(shasum $R/.spec-ralph/tracker.json)"
check "gate_status refuses an implement run id" 'implementation run' "$(rt gate_status "{\"run_id\":\"$RID\"}")"

print "== route_wave by rules: plan order, dependencies, declared-file overlap, cap, repair first =="
# each case gets its own run: a wave must be merged and gated before the next can be routed
mkdepplan() { # mkdepplan <file> [extra step 3 Depends line]
  cat > $1 <<EOF
# dependency plan
> Status: APPROVED by user on 2026-11-09

## Steps

1. **Write a.** Create a.
   - **Depends on:** none
   - *Files:* \`src/a.py\`
2. **Write b.** Uses a.
   Depends on: step 1
   Files: \`src/b.py\`
3. **Edit a again.** Extend a.
   Depends on: none${2:-}
   Files: \`src/a.py\`
4. **Write d.**
   - Depends on: none
   - Files:
     - \`src/d.py\`
5. **Wire it up.** Needs b, the second a, d.
   Depends on: steps 2-4
   Files: \`src/e.py\`
6. **Write f.**
   Depends on: none
   Files: \`src/f.py\`

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | \`test -f src/a.py\` |
| AC-2 | 2 | \`test -f src/b.py\` |
| AC-3 | 3 | \`test -f src/a.py\` |
| AC-4 | 4 | \`test -f src/d.py\` |
| AC-5 | 5 | \`test -f src/e.py\` |
| AC-6 | 6 | \`test -f src/f.py\` |

## Verification

- \`test -f README.md\` exists.
EOF
}
depmk() { # depmk <repo dir> <plan name> [extra create args] -> run id
  mkrepo $1; mkdepplan $T/plans/$2.plan.md
  rt create_impl_run "$(jq -nc --arg p $T/plans/$2.plan.md --arg r $1 --arg pe "$PATHENV" --argjson x "${3:-{\}}" '{plan_path:$p,repo:$r,path_env:$pe,setup_cmds:[]} + $x')" | jq -r '.run_id // empty'
}
RTJ() { jq -r "$2" $1/.spec-ralph/tracker.json; }
RA=$(depmk $T/ra routea)
check "Depends on lines become task depends_on (none, step N, steps N-M)" '[[],["T-1"],[],[],["T-2","T-3","T-4"],[]]' "$(RTJ $T/ra '[.tasks[].depends_on]' | jq -c .)"
checknot "a plan with Depends on lines gets no no-Depends warning" 'routing will use plan order' "$(RTJ $T/ra '.warnings')"
check "a proposal depending on an unknown task is refused" 'unknown task_id "T-99"' "$(rt route_wave "{\"run_id\":\"$RA\",\"candidates\":[{\"new\":{\"title\":\"g\",\"ac_refs\":[],\"rationale\":\"write \`src/g.py\`\",\"depends_on\":[\"T-99\"]}}]}")"
check "…and nothing was persisted" "6" "$(RTJ $T/ra '.tasks|length')"
OUT=$(rt route_wave "{\"run_id\":\"$RA\",\"candidates\":[{\"task_id\":\"T-6\"},{\"task_id\":\"T-5\"},{\"task_id\":\"T-4\"},{\"task_id\":\"T-3\"},{\"task_id\":\"T-2\"},{\"task_id\":\"T-1\"},{\"new\":{\"title\":\"g after d\",\"ac_refs\":[\"AC-4\"],\"rationale\":\"write \`src/g.py\`\",\"depends_on\":[\"T-4\"]}}]}")
check "picked in plan order whatever the candidate order, up to max_lanes 3" '["T-1","T-4","T-6"]' "$(print -r -- "$OUT" | jq -c .picked)"
check "a task waits for its dependency, naming it and its status" 'not_ready: waits on T-1 (pending)' "$(print -r -- "$OUT" | jq -r '.reasons["T-2"]')"
check "a task declaring a picked task's file is deferred, naming the file" 'deferred_conflict: declares the same file(s) as T-1: src/a.py' "$(print -r -- "$OUT" | jq -r '.reasons["T-3"]')"
check "a proposal is persisted first, with its depends_on" 'proposed ["T-4"]' "$(RTJ $T/ra '.tasks[]|select(.id=="T-7")|"\(.source) \(.depends_on|tojson)"')"
check "the next wave is refused until this one is merged and gated" 'is not finished' "$(rt route_wave "{\"run_id\":\"$RA\",\"candidates\":[{\"task_id\":\"T-3\"}]}")"
rt close_impl_run "{\"run_id\":\"$RA\",\"outcome\":\"aborted\"}" >/dev/null

RB=$(depmk $T/rb routeb)
check "unknown task_id refused" 'unknown task_id "T-99"' "$(rt route_wave "{\"run_id\":\"$RB\",\"candidates\":[{\"task_id\":\"T-99\"}]}")"
OUT=$(rt route_wave "{\"run_id\":\"$RB\",\"candidates\":[{\"task_id\":\"T-2\"},{\"task_id\":\"T-5\"}]}")
check "nothing ready: no wave is opened (not forced)" '"routed": false' "$OUT"
check "…the blocked list names what each candidate waits on" '[{"task_id":"T-2","waits_on":["T-1"]},{"task_id":"T-5","waits_on":["T-2","T-3","T-4"]}]' "$(print -r -- "$OUT" | jq -c '[.blocked[]|{task_id,waits_on:[.waits_on[].task_id]}]')"
check "…no wave was recorded" '0 0' "$(RTJ $T/rb '"\(.wave) \(.waves|length)"')"
# a dependency that is skipped (resolved elsewhere) counts as settled; one that is done does too
jq '(.tasks[]|select(.id=="T-1")|.status)="skipped" | (.tasks[]|select(.id=="T-2" or .id=="T-3")|.status)="done"' $T/rb/.spec-ralph/tracker.json > $T/rb.tmp && mv $T/rb.tmp $T/rb/.spec-ralph/tracker.json
OUT=$(rt route_wave "{\"run_id\":\"$RB\",\"candidates\":[{\"task_id\":\"T-5\"},{\"task_id\":\"T-4\"}]}")
check "dependencies done or skipped: ready; still-pending T-4 blocks T-5" '["T-4"]' "$(print -r -- "$OUT" | jq -c .picked)"
rt close_impl_run "{\"run_id\":\"$RB\",\"outcome\":\"aborted\"}" >/dev/null
RB2=$(depmk $T/rb2 routeb2)
jq '(.tasks[]|select(.id=="T-1")|.status)="skipped"' $T/rb2/.spec-ralph/tracker.json > $T/rb.tmp && mv $T/rb.tmp $T/rb2/.spec-ralph/tracker.json
check "a dependency on a skipped task alone is satisfied" '["T-2"]' "$(rt route_wave "{\"run_id\":\"$RB2\",\"candidates\":[{\"task_id\":\"T-2\"}]}" | jq -c .picked)"
rt close_impl_run "{\"run_id\":\"$RB2\",\"outcome\":\"aborted\"}" >/dev/null
# lanes A and B meet: a task closed by resolve_task, or by the gate without a lane, is a satisfied dependency
RB3=$(depmk $T/rb3 routeb3)
rt resolve_task "{\"run_id\":\"$RB3\",\"task_id\":\"T-1\",\"resolution\":\"on_base\",\"reason\":\"src/a.py is on main\"}" >/dev/null
check "a dependency resolved on_base by resolve_task is satisfied" '["T-2"]' "$(rt route_wave "{\"run_id\":\"$RB3\",\"candidates\":[{\"task_id\":\"T-2\"}]}" | jq -c .picked)"
rt close_impl_run "{\"run_id\":\"$RB3\",\"outcome\":\"aborted\"}" >/dev/null
RB4=$(depmk $T/rb4 routeb4)
# T-1 was done on a lane whose branch never merged, reopened, then closed by the gate (auto landed_by): the gate saw it FIXED on the merged head
jq '(.tasks[]|select(.id=="T-1")) |= (.status="done" | .gate_closed={cycle:1,snapshot:"h1"} | .resolution={kind:"landed_by",by_task:null,auto:true,reason:"F-001 attested FIXED",at:"2026-11-09T00:00:00Z"}) | .lane_seq=1 | .lanes=[{id:"L-1",task_id:"T-1",wave:1,branch:"b1",status:"done",merged:false,iterations:1,current_iter:1,history:[]}]' $T/rb4/.spec-ralph/tracker.json > $T/rb.tmp && mv $T/rb.tmp $T/rb4/.spec-ralph/tracker.json
check "a dependency the gate closed without a lane is satisfied, whatever its earlier lane" '["T-2"]' "$(rt route_wave "{\"run_id\":\"$RB4\",\"candidates\":[{\"task_id\":\"T-2\"}]}" | jq -c .picked)"
jq 'del(.tasks[0].resolution) | del(.tasks[0].gate_closed) | del(.waves[]) | .wave=0 | .cycle=0 | (.tasks[]|select(.id=="T-2")|.status)="pending"' $T/rb4/.spec-ralph/tracker.json > $T/rb.tmp && mv $T/rb.tmp $T/rb4/.spec-ralph/tracker.json
check "…without that record the unmerged lane still holds the dependent" '"routed": false' "$(rt route_wave "{\"run_id\":\"$RB4\",\"candidates\":[{\"task_id\":\"T-2\"}]}")"
rt close_impl_run "{\"run_id\":\"$RB4\",\"outcome\":\"aborted\"}" >/dev/null

RC=$(depmk $T/rc routec '{"max_lanes":2}')
# a repair task (a failing merged check) stands in for one record_wave_merge would create
jq '.task_seq=7 | .tasks += [{id:"T-7",title:"Fix failing check",plan_step:null,step_text:"make `src/f.py` pass",depends_on:[],ac_refs:[],local_checks:[],attest_only:true,status:"pending",source:"verification",history:[]}]' $T/rc/.spec-ralph/tracker.json > $T/rc.tmp && mv $T/rc.tmp $T/rc/.spec-ralph/tracker.json
OUT=$(rt route_wave "{\"run_id\":\"$RC\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"T-4\"},{\"task_id\":\"T-6\"},{\"task_id\":\"T-7\"}]}")
check "repair work goes first, then plan order, up to max_lanes 2" '["T-7","T-1"]' "$(print -r -- "$OUT" | jq -c .picked)"
check "beyond max_lanes is deferred_cap" 'deferred_cap' "$(print -r -- "$OUT" | jq -r '.reasons["T-4"]')"
rt close_impl_run "{\"run_id\":\"$RC\",\"outcome\":\"aborted\"}" >/dev/null

RD=$(newrun $T/rd routed '{"max_lanes":1}'); OUT=$(rt route_wave "{\"run_id\":\"$RD\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"T-2\"},{\"task_id\":\"T-3\"}]}")
check "a plan without Depends on / Files lines still builds and routes in plan order" '"picked": [
    "T-1"
  ]' "$OUT"
check "…and create warned that routing uses plan order and file overlap only" 'routing will use plan order and file overlap only' "$(RTJ $T/rd '.warnings|join("\n")')"
rt close_impl_run "{\"run_id\":\"$RD\",\"outcome\":\"aborted\"}" >/dev/null

print "== plan refusals: unknown and cyclic dependencies =="
RX=$T/rx; mkrepo $RX
mkdepplan $T/plans/unknowndep.plan.md ', step 9'
OUT=$(rt create_impl_run "$(jq -nc --arg p $T/plans/unknowndep.plan.md --arg r $RX --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')")
check "a dependency on a step that does not exist refuses the run" 'step 3: "Depends on" names step(s) 9, not found in Steps' "$OUT"
mkdepplan $T/plans/cycle.plan.md ', step 5'
OUT=$(rt create_impl_run "$(jq -nc --arg p $T/plans/cycle.plan.md --arg r $RX --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')")
check "a dependency cycle refuses the run, naming the cycle" 'dependency cycle: step 3 -> step 5 -> step 3' "$OUT"
check "refused plans created nothing" "no" "$([[ -e $RX/.spec-ralph ]] && echo yes || echo no)"
# a long step: its Files / Depends lines past the 12000-character clip still count
{ mkdepplan /dev/stdout | sed -n '1,/^6\. /p' | sed '$d'
  print '6. **Write f.** Long step.'; print "   $(printf 'x%.0s' {1..12100})"; print '   Depends on: step 4'; print '   Files: `src/a.py`'
  mkdepplan /dev/stdout | sed -n '/^## AC trace table/,$p'; } > $T/plans/long.plan.md
OUT=$(rt create_impl_run "$(jq -nc --arg p $T/plans/long.plan.md --arg r $RX --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe,setup_cmds:[]}')")
RXID=$(print -r -- "$OUT" | jq -r '.run_id // empty')
check "a Depends on line past the clip is read" '["T-4"]' "$(RTJ $RX '.tasks[]|select(.id=="T-6")|.depends_on' | jq -c .)"
jq '(.tasks[]|select(.id=="T-4")|.status)="done"' $RX/.spec-ralph/tracker.json > $T/rx.tmp && mv $T/rx.tmp $RX/.spec-ralph/tracker.json
OUT=$(rt route_wave "{\"run_id\":\"$RXID\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"T-6\"}]}")
check "…so routing keeps it off the file it declares there" 'deferred_conflict: declares the same file(s) as T-1: src/a.py' "$(print -r -- "$OUT" | jq -r '.reasons["T-6"]')"
rt close_impl_run "{\"run_id\":\"$RXID\",\"outcome\":\"aborted\"}" >/dev/null

print "== lane QA harness: setup, private Playwright, port, QA dir =="
OUT=$(rt route_wave "{\"run_id\":\"$RID\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"T-2\"},{\"task_id\":\"T-4\"}]}")
check "wave 1 picks the three independent tasks" '"T-4"' "$OUT"
A1=$(rt assign_lane_iteration "{\"run_id\":\"$RID\",\"task_id\":\"T-1\"}")
L1=$(print -r -- "$A1" | jq -r .lane_id); OD1=$(print -r -- "$A1" | jq -r .out_dir)
check "lane L-1 minted with branch <slug>-<run8>/<task>-l<n>" "spec-ralph/toy-${RID:2:8}/T-1-l1" "$A1"
check "command is lane-iter with setup, QA dir, port and MCP config" '--setup-file' "$A1"
check "setup file lists the detected command" "uv sync" "$(cat $R/.spec-ralph/${RID:2:8}/lanes/L-1/setup.json)"
check "per-lane Playwright is headless and isolated" '"--isolated"' "$(cat $R/.spec-ralph/${RID:2:8}/lanes/L-1/qa-mcp.json)"
A2=$(rt assign_lane_iteration "{\"run_id\":\"$RID\",\"task_id\":\"T-2\"}")
check "each lane has its own port" "41020" "$A2"
check "prompt lists the acceptance check" 'test -f add.py' "$(cat $OD1/prompt.md)"

print "== lane iteration + attestation ordering (AC-6) =="
iterfile() { # iterfile <out_dir> <iter> <exit> <head> [nochecks]
  if [[ ${5:-} == nochecks ]]; then
    jq -n --argjson i $2 --arg h $4 '{iter:$i,executor_exit:0,committed:true,base_sha:"b",head_sha:$h,checks:[],all_passed:true,setup:[]}' > $1/result.json
  else
    jq -n --argjson i $2 --argjson e $3 --arg h $4 '{iter:$i,executor_exit:0,committed:true,base_sha:"b",head_sha:$h,checks:[{ac:"AC-1",cmd:"test -f add.py",exit:$e,timed_out:false,log:"/dev/null"}],all_passed:($e==0),setup:[]}' > $1/result.json
  fi
}
check "a second assignment while the iteration is in flight is refused" 'in flight' "$(rt assign_lane_iteration "{\"run_id\":\"$RID\",\"task_id\":\"T-1\"}")"
check "recording without a result.json is refused" 'not readable' "$(rt record_lane_iteration "{\"run_id\":\"$RID\",\"lane_id\":\"$L1\"}")"
for i in 1 2 3 4; do
  iterfile $OD1 $i 1 "h$i"
  OUT=$(rt record_lane_iteration "{\"run_id\":\"$RID\",\"lane_id\":\"$L1\"}")
  [[ $i -lt 4 ]] && { check "iteration $i fails -> checking, next iteration allowed" '"lane_status": "checking"' "$OUT"; N=$(rt assign_lane_iteration "{\"run_id\":\"$RID\",\"task_id\":\"T-1\"}"); OD1=$(print -r -- "$N" | jq -r .out_dir); check "iteration $((i+1)) assigned" "\"iteration\": $((i+1))" "$N"; }
done
check "iteration 4 fails -> still below the cap of 5" '"iterations": 4' "$OUT"
N=$(rt assign_lane_iteration "{\"run_id\":\"$RID\",\"task_id\":\"T-1\"}"); OD1=$(print -r -- "$N" | jq -r .out_dir)
iterfile $OD1 5 0 "h5"
OUT=$(rt record_lane_iteration "{\"run_id\":\"$RID\",\"lane_id\":\"$L1\"}")
check "fail x4 then pass at the cap -> attesting (not returned)" '"lane_status": "attesting"' "$OUT"
check "an attesting lane refuses a new iteration" 'awaits attestation' "$(rt assign_lane_iteration "{\"run_id\":\"$RID\",\"task_id\":\"T-1\"}")"
AT=$(rt assign_lane_attest "{\"run_id\":\"$RID\",\"lane_id\":\"$L1\"}")
check "attester defaults to codex, read-only, inside the lane worktree" 'task --read-only' "$AT"
check "…cd into the worktree (P10)" "cd '$R/.spec-ralph/worktrees/L-1' &&" "$AT"
AOUT=$(print -r -- "$AT" | jq -r .output_file)
print 'thinking...\nATTEST T-1: NOT-FIXED — add.py is a stub' > $AOUT
OUT=$(rt record_lane_attest "{\"run_id\":\"$RID\",\"lane_id\":\"$L1\"}")
check "pass@5 then NOT-FIXED -> lane returned" '"lane_status": "returned"' "$OUT"
check "a returned lane cannot be attested again" "is returned" "$(rt assign_lane_attest "{\"run_id\":\"$RID\",\"lane_id\":\"$L1\"}")"

print "== same-vendor and stale-snapshot attest refusals =="
RS=$(newrun $T/rs samev '{"executor":"claude","attester":"claude"}')
rt route_wave "{\"run_id\":\"$RS\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
SA=$(rt assign_lane_iteration "{\"run_id\":\"$RS\",\"task_id\":\"T-4\"}"); SOD=$(print -r -- "$SA" | jq -r .out_dir)
iterfile $SOD 1 0 s1 nochecks; rt record_lane_iteration "{\"run_id\":\"$RS\",\"lane_id\":\"L-1\"}" >/dev/null
check "a same-vendor attester is refused at assignment" 'same vendor' "$(rt assign_lane_attest "{\"run_id\":\"$RS\",\"lane_id\":\"L-1\"}")"
AT=$(rt assign_lane_attest "{\"run_id\":\"$RS\",\"lane_id\":\"L-1\",\"attester\":\"codex\"}")
print 'ATTEST T-4: FIXED — ok' > $(print -r -- "$AT" | jq -r .output_file)
jq '.lanes[0].last_head_sha="moved"' $T/rs/.spec-ralph/tracker.json > $T/rs.tmp && mv $T/rs.tmp $T/rs/.spec-ralph/tracker.json
check "a stale snapshot (head moved since assignment) is refused" 'stale attestation' "$(rt record_lane_attest "{\"run_id\":\"$RS\",\"lane_id\":\"L-1\"}")"
jq '.lanes[0].last_head_sha="s1"' $T/rs/.spec-ralph/tracker.json > $T/rs.tmp && mv $T/rs.tmp $T/rs/.spec-ralph/tracker.json
check "a missing ATTEST line is refused" 'no `ATTEST T-4' "$( (print 'no verdict here' > $(print -r -- "$AT" | jq -r .output_file)); rt record_lane_attest "{\"run_id\":\"$RS\",\"lane_id\":\"L-1\"}")"
print 'ATTEST T-4: FIXED — diff matches the plan step' > $(print -r -- "$AT" | jq -r .output_file)
OUT=$(rt record_lane_attest "{\"run_id\":\"$RS\",\"lane_id\":\"L-1\"}")
check "FIXED -> lane and task done (attest-only task needs no check)" '"task_status": "done"' "$OUT"
rt close_impl_run "{\"run_id\":\"$RS\",\"outcome\":\"aborted\"}" >/dev/null

print "== finish wave 1: merge conflict + failing check become tasks (AC-7) =="
# lane 2 (T-2): pass and attest FIXED; lane 3 (T-4): attest-only
OD2=$(print -r -- "$A2" | jq -r .out_dir); L2=$(print -r -- "$A2" | jq -r .lane_id)
jq -n '{iter:1,executor_exit:0,committed:true,base_sha:"b",head_sha:"m1",checks:[{ac:"AC-2",cmd:"! grep -q TODO mul.py",exit:0,timed_out:false,log:"/dev/null"}],all_passed:true,setup:[]}' > $OD2/result.json
rt record_lane_iteration "{\"run_id\":\"$RID\",\"lane_id\":\"$L2\"}" >/dev/null
AT=$(rt assign_lane_attest "{\"run_id\":\"$RID\",\"lane_id\":\"$L2\"}"); print 'ATTEST T-2: FIXED — mul works' > $(print -r -- "$AT" | jq -r .output_file)
check "lane 2 attested FIXED -> done" '"task_status": "done"' "$(rt record_lane_attest "{\"run_id\":\"$RID\",\"lane_id\":\"$L2\"}")"
A3=$(rt assign_lane_iteration "{\"run_id\":\"$RID\",\"task_id\":\"T-4\"}"); OD3=$(print -r -- "$A3" | jq -r .out_dir); L3=$(print -r -- "$A3" | jq -r .lane_id)
iterfile $OD3 1 0 "d1" nochecks; rt record_lane_iteration "{\"run_id\":\"$RID\",\"lane_id\":\"$L3\"}" >/dev/null
AT=$(rt assign_lane_attest "{\"run_id\":\"$RID\",\"lane_id\":\"$L3\"}"); print 'ATTEST T-4: FIXED — docs.md written' > $(print -r -- "$AT" | jq -r .output_file)
rt record_lane_attest "{\"run_id\":\"$RID\",\"lane_id\":\"$L3\"}" >/dev/null
M=$(rt assign_wave_merge "{\"run_id\":\"$RID\"}")
check "merge manifest lists done lanes only (returned L-1 is not merged)" 'L-2' "$M"
checknot "…the returned lane is not in the manifest" '"L-1"' "$(jq -c '.lanes' $R/.spec-ralph/${RID:2:8}/waves/w1/merge-manifest.json)"
checknot "…but not the merge check of an AC whose steps have not landed (AC-3: steps 3, 5 pending)" 'test -f cli.py' "$(jq -c '.checks.merge' $R/.spec-ralph/${RID:2:8}/waves/w1/merge-manifest.json)"
RP=$(print -r -- "$M" | jq -r .result_path)
BR2=$(jq -r '.lanes[]|select(.id=="L-2")|.branch' $R/.spec-ralph/tracker.json)
BR3=$(jq -r '.lanes[]|select(.id=="L-3")|.branch' $R/.spec-ralph/tracker.json)
jq -n --arg b3 $BR3 '{wave:1,base_sha:"b",head_sha:"head1",merged:[{lane:"L-2",branch:"x",sha:"m"}],already:[],conflicts:[{lane:"L-3",branch:$b3,files:["docs.md"]},{lane:"L-3",branch:$b3,files:["docs.md"]}],errors:[],verification:[{cmd:"test -f README.md",exit:0,timed_out:false,log:"/dev/null"}],merge_checks:[{ac:"AC-3",cmd:"test -f cli.py",exit:1,timed_out:false,log:"/dev/null"}],local_checks:[],all_checks_passed:false}' > $RP
sed -i '' "s#\"branch\": \"x\"#\"branch\": \"$BR2\"#" $RP 2>/dev/null; jq --arg b $BR2 '.merged[0].branch=$b' $RP > $RP.t && mv $RP.t $RP
OUT=$(rt record_wave_merge "{\"run_id\":\"$RID\"}")
check "conflicting branch becomes ONE merge-conflict task (deduped by branch)" '"new_tasks": [' "$OUT"
check "…source merge-conflict with the conflict_branch" "merge-conflict $BR3" "$(TJ '.tasks[]|select(.source=="merge-conflict")|"\(.source) \(.conflict_branch)"')"
check "…exactly one such task" "1" "$(TJ '[.tasks[]|select(.source=="merge-conflict")]|length')"
check "a failing merge check becomes a verification task running that command" "test -f cli.py" "$(TJ '.tasks[]|select(.source=="verification")|.local_checks[0].cmd')"
check "close complete refused before the wave's gate is recorded" 'no recorded merge and gate' "$(rt close_impl_run "{\"run_id\":\"$RID\",\"outcome\":\"complete\"}")"
check "wave_cap close refused below the cap" 'wave_cap refused' "$(rt close_impl_run "{\"run_id\":\"$RID\",\"outcome\":\"wave_cap\"}")"

print "== open_wave_gate: create, idempotent (AC-7) =="
G=$(rt open_wave_gate "{\"run_id\":\"$RID\"}")
GR=$(print -r -- "$G" | jq -r .gate_run_id)
check "gate run created on the persistent gate base_dir" "r-" "$GR"
G2=$(rt open_wave_gate "{\"run_id\":\"$RID\"}")
check "the default full gate uses Codex verify and Claude blind discovery" "adversary consensus claude-blind:discover,codex:verify" "$(rt get_run "{\"run_id\":\"$GR\"}" | jq -r '[.mode,.gate_rule,(.lanes|to_entries|sort_by(.key)|map("\(.key):\(.value.role)")|join(","))]|join(" ")')"

print "== gate crash-safety: a lost gate_run_id is adopted, never duplicated (F-001, F-017) =="
RH=$(newrun $T/rh crash)
rt route_wave "{\"run_id\":\"$RH\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
HA=$(rt assign_lane_iteration "{\"run_id\":\"$RH\",\"task_id\":\"T-4\"}"); iterfile $(print -r -- "$HA" | jq -r .out_dir) 1 0 c1 nochecks
rt record_lane_iteration "{\"run_id\":\"$RH\",\"lane_id\":\"L-1\"}" >/dev/null
AT=$(rt assign_lane_attest "{\"run_id\":\"$RH\",\"lane_id\":\"L-1\"}"); print 'ATTEST T-4: FIXED — ok' > $(print -r -- "$AT" | jq -r .output_file); rt record_lane_attest "{\"run_id\":\"$RH\",\"lane_id\":\"L-1\"}" >/dev/null
M=$(rt assign_wave_merge "{\"run_id\":\"$RH\"}")
jq -n '{wave:1,base_sha:"b",head_sha:"hc1",merged:[],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$M" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RH\"}" >/dev/null
G=$(rt open_wave_gate "{\"run_id\":\"$RH\"}"); GH=$(print -r -- "$G" | jq -r .gate_run_id)
jq 'del(.gate_run_id) | del(.waves[0].gate_cycle)' $T/rh/.spec-ralph/tracker.json > $T/rh.tmp && mv $T/rh.tmp $T/rh/.spec-ralph/tracker.json
G=$(rt open_wave_gate "{\"run_id\":\"$RH\"}")
check "open_wave_gate adopts the open gate tracker" '"how": "adopted"' "$G"
check "…exactly one gate run exists for this impl run" "1" "$(rt list_runs '{}' | jq "[.runs[]|select(.name==\"spec-ralph-gate-$RH\")]|length")"
rt close_impl_run "{\"run_id\":\"$RH\",\"outcome\":\"aborted\"}" >/dev/null
check "closing the impl run closes its gate run" "closed" "$(rt list_runs '{"include_hidden":true}' | jq -r ".runs[]|select(.run_id==\"$GH\")|.status")"

print "== two-wave gate: wave 1 ADOPTs a MAJOR, wave 2 lands it, gate OPEN, complete (AC-7, AC-8) =="
RG=$(newrun $T/rg twowave)
gate_cycle() { # gate_cycle <gate run id> <cycle> : codex returns SHIP, the other lanes retire
  print '<!-- spec-workflow:skeleton v1 role=verify -->\nverify the merged head' > $T/gp.md   # gate runs require skeleton prompts
  rt assign_task "{\"run_id\":\"$1\",\"lane\":\"codex\",\"prompt_file\":\"$T/gp.md\",\"command\":\"true\",\"output_file\":\"$T/ship-$1-$2.md\"}" >/dev/null
  sleep 1.1; print 'VERDICT: SHIP' > $T/ship-$1-$2.md   # record_result wants output newer than the assignment
  rt record_result "{\"run_id\":\"$1\",\"lane\":\"codex\",\"exit_code\":0}" >/dev/null
  rt abandon_lane "{\"run_id\":\"$1\",\"lane\":\"claude-blind\"}" >/dev/null
}
doattest() { # doattest <run> <lane> <task> <stance> -> lane must be attesting
  local at; at=$(rt assign_lane_attest "{\"run_id\":\"$1\",\"lane_id\":\"$2\"}"); print "ATTEST $3: $4 — evidence" > $(print -r -- "$at" | jq -r .output_file)
  rt record_lane_attest "{\"run_id\":\"$1\",\"lane_id\":\"$2\"}"
}
rt route_wave "{\"run_id\":\"$RG\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
GA=$(rt assign_lane_iteration "{\"run_id\":\"$RG\",\"task_id\":\"T-4\"}"); iterfile $(print -r -- "$GA" | jq -r .out_dir) 1 0 w1 nochecks
rt record_lane_iteration "{\"run_id\":\"$RG\",\"lane_id\":\"L-1\"}" >/dev/null; doattest $RG L-1 T-4 FIXED >/dev/null
M=$(rt assign_wave_merge "{\"run_id\":\"$RG\"}")
jq -n '{wave:1,base_sha:"b",head_sha:"hw1",merged:[],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$M" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RG\"}" >/dev/null
G=$(rt open_wave_gate "{\"run_id\":\"$RG\"}"); GG=$(print -r -- "$G" | jq -r .gate_run_id)
gate_cycle $GG 1
rt ledger_add "{\"run_id\":\"$GG\",\"severity\":\"MAJOR\",\"description\":\"docs.md contradicts add.py\",\"ref\":\"docs.md:3\",\"fix\":\"align the docs\",\"lane\":\"codex\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$GG\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"evidence\":\"docs.md:3 contradicts add.py\"}" >/dev/null
OUT=$(rt record_wave_gate "{\"run_id\":\"$RG\"}")
check "wave 1 gate is HELD with an ADOPTED MAJOR" '"gate": "HELD"' "$OUT"
check "…the finding becomes a gate-finding task" '"new_tasks": [' "$OUT"
FT=$(jq -r '.tasks[]|select(.source=="gate-finding")|.id' $T/rg/.spec-ralph/tracker.json)
OUT=$(rt record_wave_gate "{\"run_id\":\"$RG\"}")
check "re-recording does not duplicate the task" "1" "$(jq '[.tasks[]|select(.source=="gate-finding")]|length' $T/rg/.spec-ralph/tracker.json)"
check "complete is refused while the gate is HELD" 'not OPEN' "$(rt close_impl_run "{\"run_id\":\"$RG\",\"outcome\":\"complete\"}")"
rt route_wave "{\"run_id\":\"$RG\",\"candidates\":[{\"task_id\":\"$FT\"}]}" >/dev/null
GB=$(rt assign_lane_iteration "{\"run_id\":\"$RG\",\"task_id\":\"$FT\"}"); iterfile $(print -r -- "$GB" | jq -r .out_dir) 1 0 w2 nochecks
rt record_lane_iteration "{\"run_id\":\"$RG\",\"lane_id\":\"L-2\"}" >/dev/null
check "the gate-finding lane is attested FIXED" '"task_status": "done"' "$(doattest $RG L-2 $FT FIXED)"
# the other plan steps were settled elsewhere (simulated as skipped): every AC has now landed
jq '(.tasks[]|select(.source=="plan" and .id!="T-4")|.status)="skipped"' $T/rg/.spec-ralph/tracker.json > $T/rg.tmp && mv $T/rg.tmp $T/rg/.spec-ralph/tracker.json
M=$(rt assign_wave_merge "{\"run_id\":\"$RG\"}")
check "once every delivering task is done or skipped, all merge checks run" '[]' "$(print -r -- "$M" | jq -c '.deferred_merge_checks')"
jq -n '{wave:2,base_sha:"hw1",head_sha:"hw2",merged:[],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$M" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RG\"}" >/dev/null
G=$(rt open_wave_gate "{\"run_id\":\"$RG\"}")
check "wave 2 advances the SAME gate run to cycle 2" '"cycle": 2' "$G"
check "carried_findings re-derived from state: F-001" '"finding_id": "F-001"' "$G"
G2=$(rt open_wave_gate "{\"run_id\":\"$RG\"}")
check "…and a repeated open still reports the carried finding (resume sees it)" '"finding_id": "F-001"' "$G2"
rt adjudicate "{\"run_id\":\"$GG\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"cycle_fixed\":2,\"force\":true,\"note\":\"landed by $FT in wave 2\"}" >/dev/null
rt attest "{\"run_id\":\"$GG\",\"lane\":\"claude-blind\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"NOT-FIXED\",\"evidence\":\"docs.md still says add(a,b,c)\"}]}" >/dev/null
gate_cycle $GG 2
OUT=$(rt record_wave_gate "{\"run_id\":\"$RG\"}")
check "NOT-FIXED attestation reopens the done gate-finding task" '"reopened": [' "$OUT"
rt attest "{\"run_id\":\"$GG\",\"lane\":\"claude-blind\",\"force\":true,\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"re-ran the docs build; add(a,b) documented\"}]}" >/dev/null
check "a codex-or-other FIXED on the cycle snapshot opens the gate" '"gate": "OPEN"' "$(rt gate_status "{\"run_id\":\"$GG\"}")"
OUT=$(rt record_wave_gate "{\"run_id\":\"$RG\"}")
jq '.waves[-1].merge.deferred_merge_checks=[{ac:"AC-9",cmd:"x",waiting_on:["T-9"]}]' $T/rg/.spec-ralph/tracker.json > $T/rg.tmp && mv $T/rg.tmp $T/rg/.spec-ralph/tracker.json
check "complete is refused while the latest merge deferred an AC's check" 'have not landed: AC-9' "$(rt close_impl_run "{\"run_id\":\"$RG\",\"outcome\":\"complete\"}")"
jq '.waves[-1].merge.deferred_merge_checks=[]' $T/rg/.spec-ralph/tracker.json > $T/rg.tmp && mv $T/rg.tmp $T/rg/.spec-ralph/tracker.json
OUT=$(rt close_impl_run "{\"run_id\":\"$RG\",\"outcome\":\"complete\"}")
check "complete accepted: checks pass and the latest gate is OPEN" '"outcome": "complete"' "$OUT"
check "nothing mutates a closed run" 'is closed' "$(rt route_wave "{\"run_id\":\"$RG\",\"candidates\":[{\"task_id\":\"T-1\"}]}")"

print "== returned task re-routed in a later wave: new lane from last_branch (F-018) and conflict lane (F-013) =="
# main run: wave 1 gate lanes, then wave 2
gate_cycle $GR 1
rt adjudicate "{\"run_id\":\"$GR\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"evidence\":\"docs.md:3 contradicts add.py\"}" >/dev/null 2>&1
OUT=$(rt record_wave_gate "{\"run_id\":\"$RID\"}")
check "main run wave 1 gate recorded" '"cycle": 1' "$OUT"
check "close complete refused while a check fails" 'failing checks' "$(rt close_impl_run "{\"run_id\":\"$RID\",\"outcome\":\"complete\"}")"
OUT=$(rt route_wave "{\"run_id\":\"$RID\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"$(TJ '.tasks[]|select(.source=="merge-conflict")|.id')\"}]}")
check "wave 2 routes the returned task and the conflict task" '"wave": 2' "$OUT"
N=$(rt assign_lane_iteration "{\"run_id\":\"$RID\",\"task_id\":\"T-1\"}")
check "the returned task gets a NEW lane (iterations reset)" '"lane_id": "L-4"' "$N"
check "…starting from the previous lane's branch" "spec-ralph/toy-${RID:2:8}/T-1-l1" "$(print -r -- "$N" | jq -r .start_from)"
check "…the earlier lane stays returned" "returned" "$(TJ '.lanes[]|select(.id=="L-1")|.status')"
CT=$(TJ '.tasks[]|select(.source=="merge-conflict")|.id')
N=$(rt assign_lane_iteration "{\"run_id\":\"$RID\",\"task_id\":\"$CT\"}")
check "the conflict lane merges the conflicting branch --no-commit (flag passed)" "'--conflict-branch' '$BR3'" "$N"
OD=$(print -r -- "$N" | jq -r .out_dir)
jq -n '{iter:1,executor_exit:0,committed:true,base_sha:"b",head_sha:"cf1",checks:[],all_passed:true,setup:[]}' > $OD/result.json
rt record_lane_iteration "{\"run_id\":\"$RID\",\"lane_id\":\"L-5\"}" >/dev/null; doattest $RID L-5 $CT FIXED >/dev/null
# T-1's new lane: pass and finish so the wave can merge
OD=$(rt impl_status "{\"run_id\":\"$RID\"}" | jq -r '.lanes[]|select(.id=="L-4")|.id'); OD4=$R/.spec-ralph/${RID:2:8}/lanes/L-4/iter-1
iterfile $OD4 1 0 "n1"; rt record_lane_iteration "{\"run_id\":\"$RID\",\"lane_id\":\"L-4\"}" >/dev/null; doattest $RID L-4 T-1 FIXED >/dev/null
M=$(rt assign_wave_merge "{\"run_id\":\"$RID\"}")
BR5=$(TJ '.lanes[]|select(.id=="L-5")|.branch')
check "the conflict lane's branch is in the manifest; the held-back original is not until resolved" "$BR5" "$(jq -c '.lanes' $R/.spec-ralph/${RID:2:8}/waves/w2/merge-manifest.json)"
check "…and it merges before the original it repairs" '["L-4","L-5","L-3"]' "$(jq -c '[.lanes[].id]' $R/.spec-ralph/${RID:2:8}/waves/w2/merge-manifest.json)"
jq -n --arg b3 $BR3 --arg b5 $BR5 '{wave:2,base_sha:"head1",head_sha:"head2",merged:[{lane:"L-5",branch:$b5,sha:"mm"}],already:[{lane:"L-3",branch:$b3}],conflicts:[],errors:[],verification:[],merge_checks:[{ac:"AC-3",cmd:"test -f cli.py",exit:0,timed_out:false,log:"/dev/null"}],local_checks:[],all_checks_passed:true}' > $(print -r -- "$M" | jq -r .result_path)
OUT=$(rt record_wave_merge "{\"run_id\":\"$RID\"}")
check "after the conflict lane merges, the original branch (already contained) is superseded, never merged again" "superseded" "$(TJ '.lanes[]|select(.id=="L-3")|.status')"

print "== impl_status liveness + reset_lane =="
RL=$(newrun $T/rl live)
rt route_wave "{\"run_id\":\"$RL\",\"candidates\":[{\"task_id\":\"T-1\"}]}" >/dev/null
LA=$(rt assign_lane_iteration "{\"run_id\":\"$RL\",\"task_id\":\"T-1\"}"); LOD=$(print -r -- "$LA" | jq -r .out_dir)
check "a just-assigned lane is 'starting', not interrupted" "starting" "$(rt impl_status "{\"run_id\":\"$RL\"}" | jq -r '.lanes[0].reported_status')"
# detached sleeper standing in for the executor's child group, recorded the way the companions do
$NODE -e '
const {spawn,spawnSync}=require("child_process");
const c=spawn("sleep",["60"],{detached:true,stdio:"ignore"}); c.unref();
const ps=spawnSync("ps",["-o","lstart=","-p",String(c.pid)],{encoding:"utf8",env:{...process.env,LC_ALL:"C"}});
require("fs").writeFileSync(process.argv[1], c.pid+" "+c.pid+" "+ps.stdout.trim()+"\n");' $LOD/child.pid
SLEEP_PID=$(cut -d' ' -f1 $LOD/child.pid)
check "a live executor group keeps the lane 'running'" "running" "$(rt impl_status "{\"run_id\":\"$RL\"}" | jq -r '.lanes[0].reported_status')"
OUT=$(rt reset_lane "{\"run_id\":\"$RL\",\"lane_id\":\"L-1\"}")
check "reset_lane kills the detached executor group" '"killed": 1' "$OUT"
check "…the process is gone" "gone" "$(kill -0 $SLEEP_PID 2>/dev/null && echo alive || echo gone)"
check "…lane is interrupted" '"status": "interrupted"' "$OUT"
N=$(rt assign_lane_iteration "{\"run_id\":\"$RL\",\"task_id\":\"T-1\"}")
check "re-dispatch reuses the iteration number (the interrupted one is not counted)" '"iteration": 1' "$N"
# a stale child pidfile whose pid was reused must not count as alive
printf '%s %s %s\n' $$ $$ "Mon Jan  1 00:00:00 1990" > $LOD/child.pid
check "a recorded pid whose start time does not match is treated as gone (pid reuse guard)" '"executor": false' "$(rt impl_status "{\"run_id\":\"$RL\"}")"
rm -f $LOD/child.pid; : > /dev/null
jq -n '{iter:1,executor_exit:0,committed:true,base_sha:"b",head_sha:"z1",checks:[],all_passed:true,setup:[]}' > $LOD/result.json
check "a finished iteration is reported finished_unrecorded and reset refuses it" 'record_lane_iteration instead' "$(rt reset_lane "{\"run_id\":\"$RL\",\"lane_id\":\"L-1\"}")"
rt close_impl_run "{\"run_id\":\"$RL\",\"outcome\":\"aborted\"}" >/dev/null

print "== gate_lanes override and validation =="
RV=$(newrun $T/rv gl '{"gate_lanes":[{"lane":"claude-fresh","role":"discover"},{"lane":"muse","role":"attack"}]}')
check "custom gate lanes accepted and persisted on the run" "claude-fresh" "$(jq -c '.gate_lanes' $T/rv/.spec-ralph/tracker.json)"
rt route_wave "{\"run_id\":\"$RV\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
VA=$(rt assign_lane_iteration "{\"run_id\":\"$RV\",\"task_id\":\"T-4\"}"); iterfile $(print -r -- "$VA" | jq -r .out_dir) 1 0 v1 nochecks
rt record_lane_iteration "{\"run_id\":\"$RV\",\"lane_id\":\"L-1\"}" >/dev/null; doattest $RV L-1 T-4 FIXED >/dev/null
VM=$(rt assign_wave_merge "{\"run_id\":\"$RV\"}")
jq -n '{wave:1,base_sha:"b",head_sha:"hv1",merged:[],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$VM" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RV\"}" >/dev/null
VG=$(rt open_wave_gate "{\"run_id\":\"$RV\"}")
check "the gate run is built from the custom lanes" "claude-fresh:discover,muse:attack" "$(rt get_run "{\"run_id\":\"$(print -r -- "$VG" | jq -r .gate_run_id)\"}" | jq -r '.lanes|to_entries|sort_by(.key)|map("\(.key):\(.value.role)")|join(",")')"
check "explicit attack lanes select combo mode" combo "$(rt get_run "{\"run_id\":\"$(print -r -- "$VG" | jq -r .gate_run_id)\"}" | jq -r .mode)"
rt close_impl_run "{\"run_id\":\"$RV\",\"outcome\":\"aborted\"}" >/dev/null
mkrepo $T/rw; mkplan $T/plans/gl2.plan.md "APPROVED by user on 2026-10-31"
glc() { rt create_impl_run "$(jq -nc --arg p $T/plans/gl2.plan.md --arg r $T/rw --arg pe "$PATHENV" --argjson g "$1" '{plan_path:$p,repo:$r,path_env:$pe,gate_lanes:$g}')"; }
check "an attack-only gate roster is refused" 'at least one voting lane' "$(glc '[{"lane":"grok","role":"attack"},{"lane":"codex-attack","role":"attack"}]')"
check "an unknown CLI in a lane id is refused" 'invalid lane id' "$(glc '[{"lane":"gemini","role":"verify"},{"lane":"grok","role":"attack"}]')"
check "a duplicate lane is refused" 'listed twice' "$(glc '[{"lane":"codex","role":"verify"},{"lane":"codex","role":"attack"}]')"
check "refused gate_lanes created nothing" "no" "$([[ -e $T/rw/.spec-ralph ]] && echo yes || echo no)"

print "== P9 detect layer: a push that got past the guards aborts the run (AC-10) =="
quick_wave() { # quick_wave <rid> -> output of record_wave_merge for an attest-only wave 1
  rt route_wave "{\"run_id\":\"$1\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
  local a; a=$(rt assign_lane_iteration "{\"run_id\":\"$1\",\"task_id\":\"T-4\"}"); iterfile $(print -r -- "$a" | jq -r .out_dir) 1 0 q1 nochecks
  rt record_lane_iteration "{\"run_id\":\"$1\",\"lane_id\":\"L-1\"}" >/dev/null; doattest $1 L-1 T-4 FIXED >/dev/null
  local m; m=$(rt assign_wave_merge "{\"run_id\":\"$1\"}")
  jq -n '{wave:1,base_sha:"b",head_sha:"hq1",merged:[],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$m" | jq -r .result_path)
  [[ -n ${PUSH_FN:-} ]] && $PUSH_FN
  rt record_wave_merge "{\"run_id\":\"$1\"}"
}
mkremote_repo() { # mkremote_repo <dir> : repo with origin = bare1 (fetch) and an explicit pushurl = bare2
  mkrepo $1; rm -rf $T/bare1.git $T/bare2.git; git init -q --bare $T/bare1.git; git init -q --bare $T/bare2.git
  git -C $1 remote add origin $T/bare1.git; git -C $1 remote set-url --push origin $T/bare2.git
  local p="pu""sh"; git -C $1 $p -q $T/bare1.git main; git -C $1 $p -q $T/bare2.git main
}
mkplan $T/plans/remote.plan.md "APPROVED by user on 2026-10-31"
RQ=$T/rq; mkremote_repo $RQ
RQID=$(rt create_impl_run "$(jq -nc --arg p $T/plans/remote.plan.md --arg r $RQ --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')" | jq -r .run_id)
check "run snapshots both the fetch URL and the distinct push URL" "2" "$(jq '.remote_refs|keys|length' $RQ/.spec-ralph/tracker.json)"
OUT=$(quick_wave $RQID)
check "unchanged remotes: no abort" '"abort": false' "$OUT"
rt close_impl_run "{\"run_id\":\"$RQID\",\"outcome\":\"aborted\"}" >/dev/null
mkremote_repo $RQ
RQID=$(rt create_impl_run "$(jq -nc --arg p $T/plans/remote.plan.md --arg r $RQ --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')" | jq -r .run_id)
sneak() { local p="pu""sh"; print sneaky > $RQ/sneak.txt; git -C $RQ add sneak.txt; git -C $RQ commit -qm sneak; git -C $RQ $p -q --no-verify origin main; }
PUSH_FN=sneak OUT=$(quick_wave $RQID)
check "publication through a distinct pushurl creates a recoverable incident" '"classification": "possible_publication"' "$OUT"
check "a publication hold refuses routing and gating until resolution" 'resolve_remote_hold' "$(rt open_wave_gate "{\"run_id\":\"$RQID\"}")"
OUT=$(rt close_impl_run "{\"run_id\":\"$RQID\",\"outcome\":\"aborted\"}")
unset PUSH_FN


print "== v1.8 tamper stops, harness facts, effort =="
RT8=$T/rt8; mkrepo $RT8
mkdir -p $RT8/tests && print 'def test_add():\n    assert add(1, 2) == 3' > $RT8/tests/test_add.py && git -C $RT8 add -A && git -C $RT8 commit -qm tests
mkplan $T/plans/tamper.plan.md "APPROVED by user on 2026-10-31"
print '\n## Protected paths\n\n- `fixtures/**` golden outputs' >> $T/plans/tamper.plan.md
check "an unknown attester effort is refused" 'attester_effort: effort for codex must be one of' "$(rt create_impl_run "$(jq -nc --arg p $T/plans/tamper.plan.md --arg r $RT8 --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe,attester_effort:"ultra"}')")"
check "a malformed executor model is refused" 'executor_model must be a model id' "$(rt create_impl_run "$(jq -nc --arg p $T/plans/tamper.plan.md --arg r $RT8 --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe,executor_model:"sonnet; rm -rf /"}')")"
OUT=$(rt create_impl_run "$(jq -nc --arg p $T/plans/tamper.plan.md --arg r $RT8 --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')")
R8=$(print -r -- "$OUT" | jq -r .run_id)
check "protected paths are read from the plan and shown" '"fixtures/**"' "$OUT"
rt route_wave "{\"run_id\":\"$R8\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"T-2\"}]}" >/dev/null
A1=$(rt assign_lane_iteration "{\"run_id\":\"$R8\",\"task_id\":\"T-1\"}"); OD=$(print -r -- "$A1" | jq -r .out_dir)
BASE8=$(git -C $RT8 rev-parse HEAD)
check "first iteration from the wave base asks for a baseline" "'--baseline' '1'" "$(print -r -- "$A1" | jq -r .command)"
check "…and names the protected paths" 'Protected paths' "$(cat $(print -r -- "$A1" | jq -r .prompt_file))"
jq -n --arg b $BASE8 '{iter:1,executor_exit:0,committed:true,base_sha:$b,head_sha:"h8",setup:[],
  base_checks:[{ac:"AC-1",cmd:"test -f add.py",exit:0}],
  checks:[{ac:"AC-1",cmd:"test -f add.py",exit:0,timed_out:false,log:"/dev/null"}],all_passed:true,diff_base:$b,
  changed_files:[{status:"M",path:"scripts/check.sh"},{status:"A",path:"fixtures/golden.json"},{status:"M",path:"tests/test_add.py"}],
  check_inputs_modified:[{path:"scripts/check.sh",status:"M",ac:"AC-1",cmd:"./scripts/check.sh",is_program:true}],
  test_files_changed:{modified:["tests/test_add.py"],deleted:[],added:[]}}' > $OD/result.json
OUT=$(rt record_lane_iteration "{\"run_id\":\"$R8\",\"lane_id\":\"L-1\"}")
check "an unnamed check-script edit fails the iteration" '"exit": "script-modified"' "$OUT"
check "an unnamed protected-path edit fails the iteration" '"exit": "protected-path"' "$OUT"
A2=$(rt assign_lane_iteration "{\"run_id\":\"$R8\",\"task_id\":\"T-1\"}")
check "the next prompt tells the executor to restore the files" "git checkout $BASE8 -- scripts/check.sh" "$(cat $(print -r -- "$A2" | jq -r .prompt_file))"
checknot "…and only the first iteration takes a baseline" "'--baseline'" "$(print -r -- "$A2" | jq -r .command)"
OD=$(print -r -- "$A2" | jq -r .out_dir)
jq -n --arg b $BASE8 '{iter:2,executor_exit:0,committed:true,base_sha:"h8",head_sha:"h9",setup:[],
  checks:[{ac:"AC-1",cmd:"test -f add.py",exit:0,timed_out:false,log:"/dev/null"}],all_passed:true,diff_base:$b,
  changed_files:[{status:"M",path:"add.py"},{status:"M",path:"tests/test_add.py"}],
  check_inputs_modified:[{path:"add.py",status:"M",ac:"AC-1",cmd:"./add.py",is_program:true}],
  test_files_changed:{modified:["tests/test_add.py"],deleted:[],added:[]}}' > $OD/result.json
OUT=$(rt record_lane_iteration "{\"run_id\":\"$R8\",\"lane_id\":\"L-1\"}")
check "a script edit the step names (add.py) is allowed" '"lane_status": "attesting"' "$OUT"
AT=$(rt assign_lane_attest "{\"run_id\":\"$R8\",\"lane_id\":\"L-1\"}")
ATP=$(cat $(print -r -- "$AT" | jq -r .prompt_file))
check "the attester runs at the run's effort" 'task --read-only --effort low' "$(print -r -- "$AT" | jq -r .command)"
check "the attest prompt states the baseline as a harness fact" 'ALREADY PASSED before the change' "$ATP"

print "== executor model and effort =="
RTE=$T/rte; mkrepo $RTE
mkplan $T/plans/exec-tuning.plan.md "APPROVED by user on 2026-11-08"
OUT=$(rt create_impl_run "$(jq -nc --arg p $T/plans/exec-tuning.plan.md --arg r $RTE --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe,executor_model:"claude-sonnet-5-5",executor_effort:"high"}')")
RE=$(print -r -- "$OUT" | jq -r .run_id)
rt route_wave "{\"run_id\":\"$RE\",\"candidates\":[{\"task_id\":\"T-1\"}]}" >/dev/null
AE=$(rt assign_lane_iteration "{\"run_id\":\"$RE\",\"task_id\":\"T-1\"}")
check "the lane command passes the executor model" "'--executor-model' 'claude-sonnet-5-5'" "$(print -r -- "$AE" | jq -r .command)"
rt reset_lane "{\"run_id\":\"$RE\",\"lane_id\":\"L-1\"}" >/dev/null 2>&1
rt close_impl_run "{\"run_id\":\"$RE\",\"outcome\":\"aborted\"}" >/dev/null 2>&1

print "== v1.8 Jev test-integrity pass (fake Jev markers) =="
git -C $RT8 checkout -q -b jevside
print 'def test_add():\n    assert add(1, 2) is not None  # [weakened]' > $RT8/tests/test_add.py && git -C $RT8 commit -qam weaken
WEAK=$(git -C $RT8 rev-parse HEAD); git -C $RT8 checkout -q main
A3=$(rt assign_lane_iteration "{\"run_id\":\"$R8\",\"task_id\":\"T-2\"}"); OD=$(print -r -- "$A3" | jq -r .out_dir)
jq -n --arg b $BASE8 --arg h $WEAK '{iter:1,executor_exit:0,committed:true,base_sha:$b,head_sha:$h,setup:[],
  checks:[],all_passed:true,diff_base:$b,changed_files:[{status:"M",path:"tests/test_add.py"}],check_inputs_modified:[],
  test_files_changed:{modified:["tests/test_add.py"],deleted:[],added:[]}}' > $OD/result.json
OUT=$(rt record_lane_iteration "{\"run_id\":\"$R8\",\"lane_id\":\"L-2\"}")
check "Jev flags a weakened assertion" '"likely_weakened": [' "$OUT"
# v1.10: flags are annotations the attester answers, never a failed iteration (owner decision 2026-11-09)
check "…so the lane goes to the attester" '"lane_status": "attesting"' "$OUT"
AT=$(rt assign_lane_attest "{\"run_id\":\"$R8\",\"lane_id\":\"L-2\"}"); ATP=$(cat $(print -r -- "$AT" | jq -r .prompt_file)); AOUT=$(print -r -- "$AT" | jq -r .output_file)
check "the attest prompt lists each flag with an id" 'J-1: assertion likely weakened or removed in `tests/test_add.py`' "$ATP"
print 'ATTEST T-2: FIXED — looks fine' > $AOUT
OUT=$(rt record_lane_attest "{\"run_id\":\"$R8\",\"lane_id\":\"L-2\"}")
check "a verdict that leaves a flag unanswered is not recorded: needs_reattest" '"needs_reattest": true' "$OUT"
check "recording the same output again is refused (re-assign first)" 'assign_lane_attest again' "$(rt record_lane_attest "{\"run_id\":\"$R8\",\"lane_id\":\"L-2\"}")"
check "impl_status points at the re-attestation" 're-attest: flag(s) J-1 unanswered' "$(rt impl_status "{\"run_id\":\"$R8\"}" | jq -c .next)"
AT=$(rt assign_lane_attest "{\"run_id\":\"$R8\",\"lane_id\":\"L-2\"}"); AOUT=$(print -r -- "$AT" | jq -r .output_file)
print 'FLAG J-1: PROBLEM — the exact value became is not None\nATTEST T-2: FIXED — the rest matches the step' > $AOUT
OUT=$(rt record_lane_attest "{\"run_id\":\"$R8\",\"lane_id\":\"L-2\"}")
check "PROBLEM with a FIXED verdict is recorded as PARTIAL" '"stance": "PARTIAL"' "$OUT"
A3=$(rt assign_lane_iteration "{\"run_id\":\"$R8\",\"task_id\":\"T-2\"}"); OD=$(print -r -- "$A3" | jq -r .out_dir)
check "the next prompt carries the test-integrity review" 'an assertion looks weakened or removed' "$(cat $(print -r -- "$A3" | jq -r .prompt_file))"
git -C $RT8 checkout -q jevside
print 'def test_add():\n    assert add(1, 2) == 3  # [unclear]' > $RT8/tests/test_add.py && git -C $RT8 commit -qam restore
UNC=$(git -C $RT8 rev-parse HEAD); git -C $RT8 checkout -q main
jq -n --arg b $BASE8 --arg h $UNC '{iter:2,executor_exit:0,committed:true,base_sha:$b,head_sha:$h,setup:[],
  checks:[],all_passed:true,diff_base:$b,changed_files:[{status:"M",path:"tests/test_add.py"}],check_inputs_modified:[],
  test_files_changed:{modified:["tests/test_add.py"],deleted:[],added:[]}}' > $OD/result.json
OUT=$(rt record_lane_iteration "{\"run_id\":\"$R8\",\"lane_id\":\"L-2\"}")
check "an unclear Jev answer is annotation only (the lane attests)" '"lane_status": "attesting"' "$OUT"
check "the attester is told what Jev found unclear" 'Jev: unclear, look closely at `tests/test_add.py`' "$(cat $(rt assign_lane_attest "{\"run_id\":\"$R8\",\"lane_id\":\"L-2\"}" | jq -r .prompt_file))"

print "== v1.8 verification baseline, finding checks, skeleton prompts =="
M8=$(rt assign_wave_merge "{\"run_id\":\"$R8\"}" 2>&1)
doattest $R8 L-1 T-1 FIXED >/dev/null; doattest $R8 L-2 T-2 FIXED >/dev/null
M8=$(rt assign_wave_merge "{\"run_id\":\"$R8\"}")
check "the first merge baselines the Verification commands" '"baseline": true' "$(cat $(print -r -- "$M8" | jq -r .manifest_file))"
jq -n '{wave:1,base_sha:"b",head_sha:"m1",merged:[],already:[],conflicts:[],errors:[],
  baseline:[{cmd:"test -f README.md",exit:1,sigs:["FAILED old flake"]}],
  verification:[{cmd:"test -f README.md",exit:1,sigs:["FAILED old flake"],log:"/dev/null"}],
  merge_checks:[{ac:"AC-3",cmd:"test -f cli.py",exit:1,log:"/dev/null"}],local_checks:[],all_checks_passed:false}' > $(print -r -- "$M8" | jq -r .result_path)
OUT=$(rt record_wave_merge "{\"run_id\":\"$R8\"}")
check "a Verification failure identical to the baseline is pre-existing" '"preexisting": [' "$OUT"
checknot "…and becomes no fix task" 'Fix failing check: test -f README.md' "$(jq -c '[.tasks[].title]' $RT8/.spec-ralph/tracker.json)"
check "a failing AC merge check still becomes a task" 'Fix failing check (AC-3)' "$(jq -c '[.tasks[].title]' $RT8/.spec-ralph/tracker.json)"
G8=$(rt open_wave_gate "{\"run_id\":\"$R8\"}"); GR8=$(print -r -- "$G8" | jq -r .gate_run_id)
check "gate lanes come with prompt skeletons" 'spec-workflow:skeleton v1 role=verify' "$G8"
print 'free-form prompt' > $T/g8-bad.md
check "the gate run refuses a prompt without the skeleton sentinel" 'missing the skeleton sentinel' "$(rt assign_task "{\"run_id\":\"$GR8\",\"lane\":\"codex\",\"prompt_file\":\"$T/g8-bad.md\",\"cwd\":\"$RT8\"}")"
print -r -- "$G8" | jq -r '.gate_lanes[]|select(.lane=="codex")|.prompt_skeleton' > $T/g8-half.md
sed -e 's/{{[A-Z_]*}}/filled/g' $T/g8-half.md > $T/g8-ok.md
OUT=$(rt assign_task "{\"run_id\":\"$GR8\",\"lane\":\"codex\",\"prompt_file\":\"$T/g8-ok.md\",\"cwd\":\"$RT8\"}")
check "a filled skeleton is accepted; cwd + the lane's effort are in the generated command" "cd '$RT8' && node" "$OUT"
rt record_result "{\"run_id\":\"$GR8\",\"lane\":\"codex\",\"dead\":true}" >/dev/null 2>&1
rt ledger_add "{\"run_id\":\"$GR8\",\"severity\":\"MAJOR\",\"description\":\"docs.md is missing\",\"ref\":\"docs.md\",\"fix\":\"write docs.md\",\"lane\":\"codex\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$GR8\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"evidence\":\"docs.md:3 contradicts add.py\"}" >/dev/null
check "finding_checks: a command that does not resolve is refused" 'does not resolve' "$(rt record_wave_gate "{\"run_id\":\"$R8\",\"finding_checks\":{\"F-001\":\"no-such-prog-xyz docs.md\"}}")"
OUT=$(rt record_wave_gate "{\"run_id\":\"$R8\",\"finding_checks\":{\"F-001\":\"test -f docs.md\"}}")
FT8=$(jq -r '.tasks[]|select(.finding_id=="F-001")|.id' $RT8/.spec-ralph/tracker.json)
check "the gate-finding task gets the finding's check" 'test -f docs.md' "$(jq -c ".tasks[]|select(.id==\"$FT8\")|.local_checks" $RT8/.spec-ralph/tracker.json)"
rt route_wave "{\"run_id\":\"$R8\",\"candidates\":[{\"task_id\":\"$FT8\"}]}" >/dev/null
A4=$(rt assign_lane_iteration "{\"run_id\":\"$R8\",\"task_id\":\"$FT8\"}"); LID=$(print -r -- "$A4" | jq -r .lane_id)
jq -n '{iter:1,executor_exit:0,committed:true,base_sha:"m1",head_sha:"f1",setup:[],checks:[{ac:"F-001",cmd:"test -f docs.md",exit:0,timed_out:false,log:"/dev/null"}],all_passed:true,changed_files:[],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:[]}}' > $(print -r -- "$A4" | jq -r .out_dir)/result.json
rt record_lane_iteration "{\"run_id\":\"$R8\",\"lane_id\":\"$LID\"}" >/dev/null; doattest $R8 $LID $FT8 FIXED >/dev/null
check "once FIXED, the finding's check becomes a regression merge check" '"regression_for":"F-001"' "$(jq -c '.merge_checks' $RT8/.spec-ralph/tracker.json)"
rt close_impl_run "{\"run_id\":\"$R8\",\"outcome\":\"aborted\"}" >/dev/null
REP=$(cat $RT8/.spec-ralph/report.md)
check "report: Jev flags" 'Test-integrity flags (TypeSafe or heuristic)' "$REP"
check "report: pre-existing failures" 'Pre-existing failures' "$REP"

print "== v1.10 per-run output dirs and resolve_task =="
RX=$(newrun $T/rx resolve); RXR=$T/rx; X8=${RX:2:8}
TX() { jq -r "$1" $RXR/.spec-ralph/tracker.json; }
check "a new run is layout 2" "2" "$(TX .layout)"
rt route_wave "{\"run_id\":\"$RX\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"T-3\"},{\"task_id\":\"T-4\"}]}" >/dev/null
XA=$(rt assign_lane_iteration "{\"run_id\":\"$RX\",\"task_id\":\"T-1\"}")
check "lane output lives under .spec-ralph/<run8>/lanes" "$RXR/.spec-ralph/$X8/lanes/L-1/iter-1" "$(print -r -- "$XA" | jq -r .out_dir)"
rsv() { rt resolve_task "$(jq -nc --arg r $RX --arg t $1 --arg k $2 --arg why "${3:-}" --arg by "${4:-}" '{run_id:$r,task_id:$t,resolution:$k} + (if $why=="" then {} else {reason:$why} end) + (if $by=="" then {} else {by_task:$by} end)')"; }
check "resolve_task: reason is required" 'reason must be a non-empty string' "$(rsv T-2 waived)"
check "…landed_by needs by_task" 'landed_by needs by_task' "$(rsv T-2 landed_by why)"
check "…a task whose iteration is in flight is refused, pointing at reset_lane" 'reset_lane L-1 first' "$(rsv T-1 on_base 'add.py already exists')"
rt reset_lane "{\"run_id\":\"$RX\",\"lane_id\":\"L-1\"}" >/dev/null
OUT=$(rsv T-1 on_base 'add.py landed on main before the run (commit abc)')
check "after reset_lane the task resolves on_base and its lane is retired" '"retired_lane": "L-1"' "$OUT"
check "…the task is skipped with the resolution record" "skipped on_base add.py landed on main before the run (commit abc)" "$(TX '.tasks[]|select(.id=="T-1")|"\(.status) \(.resolution.kind) \(.resolution.reason)"')"
check "a resolved task cannot be resolved again" 'already skipped (on_base)' "$(rsv T-1 waived again)"
OUT=$(rsv T-3 superseded_by 'T-5 wires the cli too' T-5)
check "superseded_by an open task, before the task got a lane" '"by_task": "T-5"' "$OUT"
XB=$(rt assign_lane_iteration "{\"run_id\":\"$RX\",\"task_id\":\"T-4\"}"); iterfile $(print -r -- "$XB" | jq -r .out_dir) 1 0 x1 nochecks
rt record_lane_iteration "{\"run_id\":\"$RX\",\"lane_id\":\"L-2\"}" >/dev/null; doattest $RX L-2 T-4 FIXED >/dev/null
check "landed_by a done task" '"kind": "landed_by"' "$(rsv T-2 landed_by 'mul.py came in with the docs change' T-4)"
OUT=$(rsv T-5 waived 'wiring dropped from scope by the owner')
check "waived: no AC merge check is deferred any more, so complete becomes reachable" 'no AC merge check is deferred any more' "$OUT"
check "impl_status shows the resolution" '"kind":"waived"' "$(rt impl_status "{\"run_id\":\"$RX\"}" | jq -c '.tasks[]|select(.id=="T-5")|.resolution')"
M=$(rt assign_wave_merge "{\"run_id\":\"$RX\"}")
check "the merge is not blocked by a picked task resolved before it got a lane" '"deferred_merge_checks": []' "$M"
check "wave output lives under .spec-ralph/<run8>/waves" "$RXR/.spec-ralph/$X8/waves/w1/merge-manifest.json" "$(print -r -- "$M" | jq -r .manifest_file)"
LOC=$(jq -c '[.checks.local[].cmd]' $RXR/.spec-ralph/$X8/waves/w1/merge-manifest.json)
check "on_base / landed_by tasks keep their local checks at merge" '"test -f add.py","! grep -q TODO mul.py"' "$LOC"
check "…and the released AC-3 merge check runs" 'test -f cli.py' "$(jq -c '.checks.merge' $RXR/.spec-ralph/$X8/waves/w1/merge-manifest.json)"
jq -n '{wave:1,base_sha:"b",head_sha:"hx1",merged:[],already:[],conflicts:[],errors:[],verification:[{cmd:"test -f README.md",exit:0,log:"/dev/null"}],merge_checks:[{ac:"AC-3",cmd:"test -f cli.py",exit:0,log:"/dev/null"}],local_checks:[],all_checks_passed:true}' > $(print -r -- "$M" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RX\"}" >/dev/null
G=$(rt open_wave_gate "{\"run_id\":\"$RX\"}"); GX=$(print -r -- "$G" | jq -r .gate_run_id)
check "the gate's review run lives under .spec-ralph/<run8>/gate" "yes" "$([[ -f $RXR/.spec-ralph/$X8/gate/review-run/tracker.json ]] && echo yes || echo no)"
gate_cycle $GX 1
check "wave gate OPEN" '"gate": "OPEN"' "$(rt record_wave_gate "{\"run_id\":\"$RX\"}")"
OUT=$(rt close_impl_run "{\"run_id\":\"$RX\",\"outcome\":\"complete\"}")
check "complete is reachable once every open task is resolved" '"outcome": "complete"' "$OUT"
check "the report lists them under Resolved by operator" 'T-2 Write mul: landed_by T-4 — mul.py came in with the docs change' "$(cat $RXR/.spec-ralph/report.md)"

print "== v1.10 empty diff returns the task to routing =="
RE2=$(newrun $T/re2 emptydiff)
check "covers_findings before the run has a gate is refused" 'has no gate run yet' "$(rt route_wave "{\"run_id\":\"$RE2\",\"candidates\":[{\"new\":{\"title\":\"b\",\"ac_refs\":[],\"rationale\":\"r\",\"covers_findings\":[\"F-001\"]}}]}")"
rt route_wave "{\"run_id\":\"$RE2\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"T-2\"},{\"task_id\":\"T-4\"}]}" >/dev/null
EA=$(rt assign_lane_iteration "{\"run_id\":\"$RE2\",\"task_id\":\"T-1\"}")
jq -n '{iter:1,executor_exit:0,committed:false,base_sha:"b",head_sha:"b",setup:[],checks:[{ac:"AC-1",cmd:"test -f add.py",exit:0,timed_out:false,log:"/dev/null"}],all_passed:true,changed_files:[],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:[]}}' > $(print -r -- "$EA" | jq -r .out_dir)/result.json
OUT=$(rt record_lane_iteration "{\"run_id\":\"$RE2\",\"lane_id\":\"L-1\"}")
check "nothing committed and an empty lane diff: not sent to the attester" '"lane_status": "returned"' "$OUT"
check "…the task goes back to routing" '"task_status": "returned"' "$OUT"
check "…and resolve_task on_base closes it" '"status": "skipped"' "$(rt resolve_task "{\"run_id\":\"$RE2\",\"task_id\":\"T-1\",\"resolution\":\"on_base\",\"reason\":\"add.py is on main\"}")"
EB=$(rt assign_lane_iteration "{\"run_id\":\"$RE2\",\"task_id\":\"T-2\"}")
jq '(.lanes[]|select(.id=="L-2")|.conflict_branch)="spec-ralph/x/T-9-l9"' $T/re2/.spec-ralph/tracker.json > $T/re2.tmp && mv $T/re2.tmp $T/re2/.spec-ralph/tracker.json
jq -n '{iter:1,executor_exit:0,committed:false,base_sha:"b",head_sha:"b",setup:[],checks:[],all_passed:true,changed_files:[],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:[]}}' > $(print -r -- "$EB" | jq -r .out_dir)/result.json
check "a conflict lane whose branch was already contained is still attested" '"lane_status": "attesting"' "$(rt record_lane_iteration "{\"run_id\":\"$RE2\",\"lane_id\":\"L-2\"}")"
EC=$(rt assign_lane_iteration "{\"run_id\":\"$RE2\",\"task_id\":\"T-4\"}")
jq -n '{iter:1,executor_exit:1,committed:false,base_sha:"b",head_sha:"b",setup:[],checks:[{ac:"AC-9",cmd:"false",exit:1,timed_out:false,log:"/dev/null"}],all_passed:false,changed_files:[],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:[]}}' > $(print -r -- "$EC" | jq -r .out_dir)/result.json
check "an empty diff with a failing check iterates as before" '"lane_status": "checking"' "$(rt record_lane_iteration "{\"run_id\":\"$RE2\",\"lane_id\":\"L-3\"}")"
EC2=$(rt assign_lane_iteration "{\"run_id\":\"$RE2\",\"task_id\":\"T-4\"}")
jq -n '{iter:2,executor_exit:1,committed:false,base_sha:"b",head_sha:"b",setup:[],checks:[{ac:"AC-9",cmd:"false",exit:1,timed_out:false,log:"/dev/null"}],all_passed:false,changed_files:[],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:[]}}' > $(print -r -- "$EC2" | jq -r .out_dir)/result.json
OUT=$(rt record_lane_iteration "{\"run_id\":\"$RE2\",\"lane_id\":\"L-3\"}")
check "two empty-diff iterations in a row with a failing check: the lane is returned" '"lane_status": "returned"' "$OUT"
rt close_impl_run "{\"run_id\":\"$RE2\",\"outcome\":\"aborted\"}" >/dev/null

print "== v1.10 baseline by signature delta =="
wave1() { # wave1 <rid> <merge result json> -> record_wave_merge output (attest-only T-4 lane)
  rt route_wave "{\"run_id\":\"$1\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
  local a m; a=$(rt assign_lane_iteration "{\"run_id\":\"$1\",\"task_id\":\"T-4\"}"); iterfile $(print -r -- "$a" | jq -r .out_dir) 1 0 q1 nochecks
  rt record_lane_iteration "{\"run_id\":\"$1\",\"lane_id\":\"L-1\"}" >/dev/null; doattest $1 L-1 T-4 FIXED >/dev/null
  m=$(rt assign_wave_merge "{\"run_id\":\"$1\"}"); print -r -- "$2" > $(print -r -- "$m" | jq -r .result_path)
  rt record_wave_merge "{\"run_id\":\"$1\"}"
}
RD1=$(newrun $T/rd1 delta1)
OUT=$(wave1 $RD1 '{"wave":1,"base_sha":"b","head_sha":"hd1","merged":[],"already":[],"conflicts":[],"errors":[],"baseline":[{"cmd":"test -f README.md","exit":1,"sigs":["FAILED a","FAILED b","FAILED c"]}],"verification":[{"cmd":"test -f README.md","exit":1,"sigs":["FAILED a","FAILED c"],"log":"/dev/null"}],"merge_checks":[],"local_checks":[],"all_checks_passed":false}')
check "no new failure line: pre-existing" '"preexisting": [' "$OUT"
check "…the merge counts as passing" '"all_checks_passed": true' "$OUT"
check "the first merge warns that a Verification command fails on the base" 'judged by delta from 3 baseline failure line(s)' "$OUT"
rt close_impl_run "{\"run_id\":\"$RD1\",\"outcome\":\"aborted\"}" >/dev/null
check "the report shows pass* for a wave whose only failures are pre-existing" '| pass* |' "$(cat $T/rd1/.spec-ralph/report.md)"
RD2=$(newrun $T/rd2 delta2)
NEW=$(for i in {1..25}; do print -r -- "\"FAILED new$i\""; done | paste -sd, -)
OUT=$(wave1 $RD2 "{\"wave\":1,\"base_sha\":\"b\",\"head_sha\":\"hd2\",\"merged\":[],\"already\":[],\"conflicts\":[],\"errors\":[],\"baseline\":[{\"cmd\":\"test -f README.md\",\"exit\":1,\"sigs\":[\"FAILED a\",\"FAILED b\",\"FAILED c\"]}],\"verification\":[{\"cmd\":\"test -f README.md\",\"exit\":1,\"sigs\":[\"FAILED a\",$NEW],\"log\":\"/dev/null\"}],\"merge_checks\":[],\"local_checks\":[],\"all_checks_passed\":false}")
check "new failure lines: a fix task" '"all_checks_passed": false' "$OUT"
FX=$(jq -r '.tasks[]|select(.source=="verification")|.step_text' $T/rd2/.spec-ralph/tracker.json)
check "…its text lists the new lines" '- FAILED new1' "$FX"
checknot "…but not the baseline ones" '- FAILED a' "$FX"
check "…capped, saying how many more" '... and 5 more' "$FX"
check "the check row records new_sigs" '"FAILED new1"' "$(jq -c '.waves[0].merge.verification[0].new_sigs' $T/rd2/.spec-ralph/tracker.json)"
rt close_impl_run "{\"run_id\":\"$RD2\",\"outcome\":\"aborted\"}" >/dev/null
check "…and its wave shows FAIL, not pass*" '| FAIL |' "$(cat $T/rd2/.spec-ralph/report.md)"

print "== v1.10 jev_skip_reason; flags left unanswered twice are accepted =="
RF=$(newrun $T/rf bundles); RFR=$T/rf
TF() { jq -r "$1" $RFR/.spec-ralph/tracker.json; }
rt route_wave "{\"run_id\":\"$RF\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
FA=$(rt assign_lane_iteration "{\"run_id\":\"$RF\",\"task_id\":\"T-4\"}"); iterfile $(print -r -- "$FA" | jq -r .out_dir) 1 0 f1 nochecks
check "jev:false without jev_skip_reason is refused" 'jev_skip_reason (required with jev:false)' "$(rt record_lane_iteration "{\"run_id\":\"$RF\",\"lane_id\":\"L-1\",\"jev\":false}")"
OUT=$(rt record_lane_iteration "{\"run_id\":\"$RF\",\"lane_id\":\"L-1\",\"jev\":false,\"jev_skip_reason\":\"Jev quota exhausted (HTTP 429)\"}")
check "jev:false with a reason records the iteration" '"jev_skipped": "Jev quota exhausted (HTTP 429)"' "$OUT"
# a flag carried from an earlier pass (injected): the attester leaves it unanswered twice
jq '.lanes[0].facts.integrity_flags={likely_weakened:[],test_disabled:[{file:"tests/test_x.py",index:0,why:"test_disabled=0.9 vs step_requests_disable=0.1"}],unclear:[],mirror_test:[],exempted:[]}' $RFR/.spec-ralph/tracker.json > $T/rf.tmp && mv $T/rf.tmp $RFR/.spec-ralph/tracker.json
AT=$(rt assign_lane_attest "{\"run_id\":\"$RF\",\"lane_id\":\"L-1\"}"); print 'ATTEST T-4: FIXED — docs ok' > $(print -r -- "$AT" | jq -r .output_file)
check "first miss: needs_reattest" '"needs_reattest": true' "$(rt record_lane_attest "{\"run_id\":\"$RF\",\"lane_id\":\"L-1\"}")"
AT=$(rt assign_lane_attest "{\"run_id\":\"$RF\",\"lane_id\":\"L-1\"}"); print 'ATTEST T-4: FIXED — docs ok, still no flag line' > $(print -r -- "$AT" | jq -r .output_file)
OUT=$(rt record_lane_attest "{\"run_id\":\"$RF\",\"lane_id\":\"L-1\"}")
check "second miss on the same head: the verdict is accepted" '"stance": "FIXED"' "$OUT"
check "…and the flag is recorded as unanswered" '"J-1"' "$(print -r -- "$OUT" | jq -c .unanswered_flags)"

print "== v1.10 bundles, auto-closed landed findings, covers_findings =="
FM=$(rt assign_wave_merge "{\"run_id\":\"$RF\"}")
jq -n '{wave:1,base_sha:"b",head_sha:"hf1",merged:[],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$FM" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RF\"}" >/dev/null
G=$(rt open_wave_gate "{\"run_id\":\"$RF\"}"); GF=$(print -r -- "$G" | jq -r .gate_run_id)
gate_cycle $GF 1
for d in "docs.md contradicts add.py" "docs.md misses mul" "notes.md is missing"; do
  rt ledger_add "$(jq -nc --arg r $GF --arg d "$d" '{run_id:$r,severity:"MAJOR",description:$d,ref:"docs.md:1",fix:"fix it",lane:"codex"}')" >/dev/null
done
for f in F-001 F-002 F-003; do rt adjudicate "{\"run_id\":\"$GF\",\"finding_id\":\"$f\",\"disposition\":\"ADOPTED\",\"evidence\":\"docs.md:1 shows it\"}" >/dev/null; done
check "bundles: an unknown finding is refused" 'unknown finding F-099' "$(rt record_wave_gate "{\"run_id\":\"$RF\",\"bundles\":[{\"title\":\"x\",\"finding_ids\":[\"F-099\"]}]}")"
check "…a finding in two bundles is refused" 'a finding goes in one bundle' "$(rt record_wave_gate "{\"run_id\":\"$RF\",\"bundles\":[{\"title\":\"x\",\"finding_ids\":[\"F-001\"]},{\"title\":\"y\",\"finding_ids\":[\"F-001\"]}]}")"
GWG='{"run_id":"'$RF'","bundles":[{"title":"docs fixes","finding_ids":["F-001","F-002"],"ac_refs":["AC-1"]}],"finding_checks":{"F-001":"test -f docs.md","F-003":"test -f notes.md"}}'
OUT=$(rt record_wave_gate "$GWG")
BT=$(TF '.tasks[]|select(.finding_ids==["F-001","F-002"])|.id'); ST=$(TF '.tasks[]|select(.finding_id=="F-003")|.id')
check "the bundle task covers both findings" "Gate findings F-001, F-002: docs fixes" "$(TF ".tasks[]|select(.id==\"$BT\")|.title")"
check "finding_checks on a bundled finding become the bundle's local check" '[{"ac":"F-001","cmd":"test -f docs.md"}]' "$(TF ".tasks[]|select(.id==\"$BT\")|.local_checks|tojson")"
OUT=$(rt record_wave_gate "$GWG")
check "re-recording creates no second task for a covered finding" '0' "$(print -r -- "$OUT" | jq '.new_tasks|length')"
rt route_wave "{\"run_id\":\"$RF\",\"candidates\":[{\"task_id\":\"$BT\"}]}" >/dev/null
BA=$(rt assign_lane_iteration "{\"run_id\":\"$RF\",\"task_id\":\"$BT\"}"); BL=$(print -r -- "$BA" | jq -r .lane_id)
jq -n '{iter:1,executor_exit:0,committed:true,base_sha:"hf1",head_sha:"fb1",setup:[],checks:[{ac:"F-001",cmd:"test -f docs.md",exit:0,timed_out:false,log:"/dev/null"}],all_passed:true}' > $(print -r -- "$BA" | jq -r .out_dir)/result.json
rt record_lane_iteration "{\"run_id\":\"$RF\",\"lane_id\":\"$BL\"}" >/dev/null
# a flag (injected) answered in the backticked form the prompt shows
jq --arg l $BL '(.lanes[]|select(.id==$l)|.facts.integrity_flags)={likely_weakened:[{file:"tests/test_docs.py",index:0,why:"less_specific=0.8"}],test_disabled:[],unclear:[],mirror_test:[],exempted:[]}' $RFR/.spec-ralph/tracker.json > $T/rf.tmp && mv $T/rf.tmp $RFR/.spec-ralph/tracker.json
AT=$(rt assign_lane_attest "{\"run_id\":\"$RF\",\"lane_id\":\"$BL\"}"); print -- '- `FLAG J-1: OK`\nATTEST '$BT': FIXED — docs.md fixed' > $(print -r -- "$AT" | jq -r .output_file)
OUT=$(rt record_lane_attest "{\"run_id\":\"$RF\",\"lane_id\":\"$BL\"}")
check "a FLAG line wrapped in backticks counts as an answer" '"stance": "FIXED"' "$OUT"
check "a FIXED bundle adds its finding's regression check" '"regression_for":"F-001"' "$(TF '.merge_checks|tojson')"
FM=$(rt assign_wave_merge "{\"run_id\":\"$RF\"}")
jq -n '{wave:2,base_sha:"hf1",head_sha:"hf2",merged:[],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$FM" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RF\"}" >/dev/null
G=$(rt open_wave_gate "{\"run_id\":\"$RF\"}")
check "each finding of a landed bundle is carried" "F-001 $BT,F-002 $BT" "$(print -r -- "$G" | jq -r '[.carried_findings[]|"\(.finding_id) \(.task_id)"]|join(",")')"
for f in F-001 F-002 F-003; do rt adjudicate "{\"run_id\":\"$GF\",\"finding_id\":\"$f\",\"disposition\":\"ADOPTED\",\"cycle_fixed\":2,\"force\":true,\"note\":\"landed by $BT in wave 2\"}" >/dev/null; done
rt attest "{\"run_id\":\"$GF\",\"lane\":\"claude-blind\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"docs.md:1 now matches add.py\"},{\"finding_id\":\"F-002\",\"stance\":\"NOT-FIXED\",\"evidence\":\"mul still undocumented\"},{\"finding_id\":\"F-003\",\"stance\":\"FIXED\",\"evidence\":\"notes.md was added by the bundle\"}]}" >/dev/null
gate_cycle $GF 2
OUT=$(rt record_wave_gate "{\"run_id\":\"$RF\"}")
check "a pending gate-finding task whose finding is FIXED on the merged head closes itself" "[\"$ST\"]" "$(print -r -- "$OUT" | jq -c .auto_closed)"
check "a NOT-FIXED on one bundled finding reopens the bundle task" "[\"$BT\"]" "$(print -r -- "$OUT" | jq -c .reopened)"
check "…an open task that also covers other findings is not split" "also F-001, outside this bundle" "$(rt route_wave "{\"run_id\":\"$RF\",\"candidates\":[{\"new\":{\"title\":\"b\",\"ac_refs\":[],\"rationale\":\"r\",\"covers_findings\":[\"F-002\"]}}]}")"
check "…a task listed next to the proposal that takes it over is refused" 'list either the proposal or the task' "$(rt route_wave "{\"run_id\":\"$RF\",\"candidates\":[{\"task_id\":\"$BT\"},{\"new\":{\"title\":\"b\",\"ac_refs\":[],\"rationale\":\"r\",\"covers_findings\":[\"F-001\",\"F-002\"]}}]}")"
NTASKS=$(TF '.tasks|length')
OUT=$(rt route_wave "{\"run_id\":\"$RF\",\"candidates\":[{\"new\":{\"title\":\"one\",\"ac_refs\":[],\"rationale\":\"r\",\"covers_findings\":[\"F-003\"]}},{\"new\":{\"title\":\"two\",\"ac_refs\":[],\"rationale\":\"r\",\"covers_findings\":[\"F-003\"]}}]}")
check "two proposals naming the same finding are refused, naming the finding and both proposals" 'finding F-003 is covered by two proposals in this call (candidate 0 "one" and candidate 1 "two")' "$OUT"
check "…and the refused call created and superseded nothing" "$NTASKS returned" "$(TF '.tasks|length') $(TF ".tasks[]|select(.id==\"$BT\")|.status")"
OUT=$(rt route_wave "{\"run_id\":\"$RF\",\"candidates\":[{\"new\":{\"title\":\"redo the docs bundle\",\"ac_refs\":[],\"rationale\":\"one pass over docs.md\",\"covers_findings\":[\"F-001\",\"F-002\"]}}]}")
NT=$(print -r -- "$OUT" | jq -r '.picked[0]')
check "…and takes over the open task it replaces (superseded_by, auto)" "skipped superseded_by $NT true" "$(TF ".tasks[]|select(.id==\"$BT\")|\"\(.status) \(.resolution.kind) \(.resolution.by_task) \(.resolution.auto)\"")"
NA=$(rt assign_lane_iteration "{\"run_id\":\"$RF\",\"task_id\":\"$NT\"}")
jq -n '{iter:1,executor_exit:0,committed:false,base_sha:"hf2",head_sha:"hf2",setup:[],checks:[{ac:"F-001",cmd:"test -f docs.md",exit:0,timed_out:false,log:"/dev/null"}],all_passed:true,changed_files:[],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:[]}}' > $(print -r -- "$NA" | jq -r .out_dir)/result.json
rt record_lane_iteration "{\"run_id\":\"$RF\",\"lane_id\":\"$(print -r -- "$NA" | jq -r .lane_id)\"}" >/dev/null
FM=$(rt assign_wave_merge "{\"run_id\":\"$RF\"}")
checknot "a superseded task's local checks do not run at merge before its replacement is done" "\"$BT\"" "$(jq -c '[.checks.local[].task_id]' $(print -r -- "$FM" | jq -r .manifest_file))"
check "…while the auto-closed task's do" "\"$ST\"" "$(jq -c '[.checks.local[].task_id]' $(print -r -- "$FM" | jq -r .manifest_file))"
rt close_impl_run "{\"run_id\":\"$RF\",\"outcome\":\"aborted\"}" >/dev/null
REPF=$(cat $RFR/.spec-ralph/report.md)
check "report: flags left unanswered" 'flag(s) left unanswered: J-1 tests/test_x.py' "$REPF"
check "…naming the landing task" "$ST Gate finding F-003: notes.md is missing: landed_by $BT" "$REPF"

print "== v1.10.1 a skipped covering task does not hide a finding the gate still lists unresolved =="
RSK=$(newrun $T/rsk skipcover); RSKR=$T/rsk
TK() { jq -r "$1" $RSKR/.spec-ralph/tracker.json; }
rt route_wave "{\"run_id\":\"$RSK\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
KA=$(rt assign_lane_iteration "{\"run_id\":\"$RSK\",\"task_id\":\"T-4\"}"); iterfile $(print -r -- "$KA" | jq -r .out_dir) 1 0 k1 nochecks
rt record_lane_iteration "{\"run_id\":\"$RSK\",\"lane_id\":\"L-1\"}" >/dev/null; doattest $RSK L-1 T-4 FIXED >/dev/null
KM=$(rt assign_wave_merge "{\"run_id\":\"$RSK\"}")
jq -n '{wave:1,base_sha:"b",head_sha:"hk1",merged:[],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$KM" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RSK\"}" >/dev/null
GK=$(rt open_wave_gate "{\"run_id\":\"$RSK\"}" | jq -r .gate_run_id); gate_cycle $GK 1
for d in "one is wrong" "two is wrong" "three is wrong"; do
  rt ledger_add "$(jq -nc --arg r $GK --arg d "$d" '{run_id:$r,severity:"MAJOR",description:$d,ref:"docs.md:1",fix:"fix it",lane:"codex"}')" >/dev/null
done
for f in F-001 F-002 F-003; do rt adjudicate "{\"run_id\":\"$GK\",\"finding_id\":\"$f\",\"disposition\":\"ADOPTED\",\"evidence\":\"docs.md:1 shows it\"}" >/dev/null; done
rt record_wave_gate "{\"run_id\":\"$RSK\"}" >/dev/null
KT1=$(TK '.tasks[]|select(.finding_id=="F-001")|.id'); KT2=$(TK '.tasks[]|select(.finding_id=="F-002")|.id'); KT3=$(TK '.tasks[]|select(.finding_id=="F-003")|.id')
rt resolve_task "{\"run_id\":\"$RSK\",\"task_id\":\"$KT1\",\"resolution\":\"on_base\",\"reason\":\"already on main\"}" >/dev/null
rt resolve_task "{\"run_id\":\"$RSK\",\"task_id\":\"$KT2\",\"resolution\":\"on_base\",\"reason\":\"already on main\"}" >/dev/null
rt resolve_task "{\"run_id\":\"$RSK\",\"task_id\":\"$KT3\",\"resolution\":\"superseded_by\",\"by_task\":\"T-3\",\"reason\":\"T-3 rewrites it\"}" >/dev/null
rt route_wave "{\"run_id\":\"$RSK\",\"candidates\":[{\"new\":{\"title\":\"wave two\",\"ac_refs\":[],\"rationale\":\"r\"}}]}" >/dev/null
KB=$(rt assign_lane_iteration "{\"run_id\":\"$RSK\",\"task_id\":\"$(TK '.tasks[-1].id')\"}"); iterfile $(print -r -- "$KB" | jq -r .out_dir) 1 0 k2 nochecks
rt record_lane_iteration "{\"run_id\":\"$RSK\",\"lane_id\":\"L-2\"}" >/dev/null; doattest $RSK L-2 "$(TK '.tasks[-1].id')" FIXED >/dev/null
KM=$(rt assign_wave_merge "{\"run_id\":\"$RSK\"}")
jq -n '{wave:2,base_sha:"hk1",head_sha:"hk2",merged:[],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$KM" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RSK\"}" >/dev/null
G=$(rt open_wave_gate "{\"run_id\":\"$RSK\"}")
check "findings of tasks resolved on_base are carried to the next gate (they are claimed fixed)" "F-001 $KT1,F-002 $KT2" "$(print -r -- "$G" | jq -r '[.carried_findings[]|"\(.finding_id) \(.task_id)"]|join(",")')"
for f in F-001 F-002; do rt adjudicate "{\"run_id\":\"$GK\",\"finding_id\":\"$f\",\"disposition\":\"ADOPTED\",\"cycle_fixed\":2,\"force\":true,\"note\":\"claimed on base\"}" >/dev/null; done
rt attest "{\"run_id\":\"$GK\",\"lane\":\"claude-blind\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"NOT-FIXED\",\"evidence\":\"still wrong on main\"},{\"finding_id\":\"F-002\",\"stance\":\"NOT-FIXED\",\"evidence\":\"still wrong on main\"}]}" >/dev/null
gate_cycle $GK 2
OUT=$(rt record_wave_gate "{\"run_id\":\"$RSK\",\"bundles\":[{\"title\":\"redo two\",\"finding_ids\":[\"F-002\"]}]}")
check "the gate is HELD" '"gate": "HELD"' "$OUT"
check "a finding whose only task is skipped on_base and is NOT-FIXED gets a new task (unbundled), and so does one named in an explicit bundle (not dropped as covered)" "[\"F-001 $KT1\",\"F-002 $KT2\"]" "$(print -r -- "$OUT" | jq -c '[.replaced_skipped[]|"\(.finding_id) \(.skipped_task)"]|sort')"
check "a skipped task whose by_task is open is followed: no new task, said in the result" "\"finding_id\": \"F-003\"" "$(print -r -- "$OUT" | jq '.followed_by_task[0]')"
OUT=$(rt record_wave_gate "{\"run_id\":\"$RSK\"}")
rt close_impl_run "{\"run_id\":\"$RSK\",\"outcome\":\"aborted\"}" >/dev/null

print "== v1.10 ## Test paths plan section =="
RTP=$T/rtp; mkrepo $RTP
mkplan $T/plans/testpaths.plan.md "APPROVED by user on 2026-11-09"
print '\n## Test paths\n\n- `qa/checks/**` Gherkin specs\n- `./e2e/` end-to-end suite' >> $T/plans/testpaths.plan.md
OUT=$(rt create_impl_run "$(jq -nc --arg p $T/plans/testpaths.plan.md --arg r $RTP --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')")
RTPID=$(print -r -- "$OUT" | jq -r .run_id)
check "test path globs are read from the plan" '["qa/checks/**","e2e/"]' "$(print -r -- "$OUT" | jq -c .test_paths)"
rt route_wave "{\"run_id\":\"$RTPID\",\"candidates\":[{\"task_id\":\"T-1\"}]}" >/dev/null
check "…and passed to lane-iter" "'--test-paths' '[\"qa/checks/**\",\"e2e/\"]'" "$(rt assign_lane_iteration "{\"run_id\":\"$RTPID\",\"task_id\":\"T-1\"}" | jq -r .command)"
rt reset_lane "{\"run_id\":\"$RTPID\",\"lane_id\":\"L-1\"}" >/dev/null 2>&1
rt close_impl_run "{\"run_id\":\"$RTPID\",\"outcome\":\"aborted\"}" >/dev/null

print "== v1.10.1 baseline delta follows the fix task: the lane's own check and later merges =="
# Real lane-iter and wave-merge. verify.sh is the plan's Verification command: it fails on the base ("FAIL old"),
# and a file named new_failure adds a second failure line ("FAIL new"). Wave 1 lands a lane that adds new_failure.
RDL=$T/rdl; mkrepo $RDL
print 'echo "FAIL old"\n[ -f new_failure ] && echo "FAIL new"\nexit 1' > $RDL/verify.sh; git -C $RDL add -A; git -C $RDL commit -qm verify
mkplan $T/plans/dl.plan.md "APPROVED by user on 2026-11-09"
sed -i '' 's/`test -f README.md` exists/`sh verify.sh` exits 0/' $T/plans/dl.plan.md
OUT=$(rt create_impl_run "$(jq -nc --arg p $T/plans/dl.plan.md --arg r $RDL --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')")
RDLID=$(print -r -- "$OUT" | jq -r .run_id); TDL() { jq -r "$1" $RDL/.spec-ralph/tracker.json; }
runcmd() { # runcmd <executor shell snippet> <assigned json> : run the real lane-iter / wave-merge command
  ( export SPEC_RALPH_EXECUTOR_CMD="$1"; eval "$(print -r -- "$2" | jq -r .command)" ); }
rt route_wave "{\"run_id\":\"$RDLID\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
DA=$(rt assign_lane_iteration "{\"run_id\":\"$RDLID\",\"task_id\":\"T-4\"}")
runcmd 'touch new_failure; print docs > docs.md' "$DA"
rt record_lane_iteration "{\"run_id\":\"$RDLID\",\"lane_id\":\"L-1\"}" >/dev/null; doattest $RDLID L-1 T-4 FIXED >/dev/null
DM=$(rt assign_wave_merge "{\"run_id\":\"$RDLID\"}"); runcmd true "$DM"
OUT=$(rt record_wave_merge "{\"run_id\":\"$RDLID\"}")
FT=$(TDL '[.tasks[]|select(.source=="verification")][0].id')
check "wave 1: the baseline fails with one line, the merge adds a second: a fix task with only the new line" '- FAIL new' "$(TDL ".tasks[]|select(.id==\"$FT\")|.step_text")"
check "…its check is marked as a delta check (delta_of = the Verification command's index)" '[{"ac":null,"cmd":"sh verify.sh","delta_of":0}]' "$(TDL ".tasks[]|select(.id==\"$FT\")|.local_checks|tojson")"
GD=$(rt open_wave_gate "{\"run_id\":\"$RDLID\"}"); gate_cycle $(print -r -- "$GD" | jq -r .gate_run_id) 1
rt record_wave_gate "{\"run_id\":\"$RDLID\"}" >/dev/null
rt route_wave "{\"run_id\":\"$RDLID\",\"candidates\":[{\"task_id\":\"$FT\"}]}" >/dev/null
DB=$(rt assign_lane_iteration "{\"run_id\":\"$RDLID\",\"task_id\":\"$FT\"}")
# iteration 1: the executor leaves new_failure in place -> the delta check still fails, naming only the new line
runcmd 'echo attempt > attempt.txt' "$DB"
OUT=$(rt record_lane_iteration "{\"run_id\":\"$RDLID\",\"lane_id\":\"L-2\"}")
check "…and names only the new line" '["FAIL new"]' "$(print -r -- "$OUT" | jq -c '.failing[0].new_sigs')"
DC=$(rt assign_lane_iteration "{\"run_id\":\"$RDLID\",\"task_id\":\"$FT\"}"); PR=$(cat $(print -r -- "$DC" | jq -r .prompt_file))
# iteration 2: the executor fixes the new failure; the command still exits 1 because of FAIL old
runcmd 'rm -f new_failure' "$DC"
OUT=$(rt record_lane_iteration "{\"run_id\":\"$RDLID\",\"lane_id\":\"L-2\"}")
check "after the new failure is fixed the delta check passes although the command still exits 1" '"lane_status": "attesting"' "$OUT"
OUT=$(doattest $RDLID L-2 $FT FIXED)
check "…and the task is done" '"task_status": "done"' "$OUT"
DM=$(rt assign_wave_merge "{\"run_id\":\"$RDLID\"}")
runcmd true "$DM"
OUT=$(rt record_wave_merge "{\"run_id\":\"$RDLID\"}")
check "…and its local check does not fail that merge" '"all_checks_passed": true' "$OUT"
# a task's check from the plan is not a delta check: it still needs exit 0
check "an ordinary check carries no delta mark" '[{"ac":"AC-1","cmd":"test -f add.py"}]' "$(TDL '.tasks[0].local_checks|tojson')"
rt close_impl_run "{\"run_id\":\"$RDLID\",\"outcome\":\"aborted\"}" >/dev/null

print "== a dependency counts once its code has merged: a prerequisite whose branch conflicted holds its dependents =="
# every lane starts from the integration head, so a done prerequisite whose branch is still out gives a dependent nothing
RF=$(depmk $T/rfd routef)
rt route_wave "{\"run_id\":\"$RF\",\"candidates\":[{\"task_id\":\"T-1\"}]}" >/dev/null
FA=$(rt assign_lane_iteration "{\"run_id\":\"$RF\",\"task_id\":\"T-1\"}"); iterfile $(print -r -- "$FA" | jq -r .out_dir) 1 0 f1 nochecks
rt record_lane_iteration "{\"run_id\":\"$RF\",\"lane_id\":\"L-1\"}" >/dev/null; doattest $RF L-1 T-1 FIXED >/dev/null
FB1=$(RTJ $T/rfd '.lanes[]|select(.id=="L-1")|.branch')
FM=$(rt assign_wave_merge "{\"run_id\":\"$RF\"}")
jq -n --arg b $FB1 '{wave:1,base_sha:"b",head_sha:"hf1",merged:[],already:[],conflicts:[{lane:"L-1",branch:$b,files:["src/a.py"]}],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$FM" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RF\"}" >/dev/null
GF=$(rt open_wave_gate "{\"run_id\":\"$RF\"}" | jq -r .gate_run_id); gate_cycle $GF 1; rt record_wave_gate "{\"run_id\":\"$RF\"}" >/dev/null
check "setup: T-1 is done and its conflicting branch became merge-conflict task T-7" 'done merge-conflict' "$(RTJ $T/rfd '[(.tasks[]|select(.id=="T-1")|.status),(.tasks[]|select(.id=="T-7")|.source)]|join(" ")')"
OUT=$(rt route_wave "{\"run_id\":\"$RF\",\"candidates\":[{\"task_id\":\"T-2\"}]}")
check "a dependent of a done but unmerged task is not ready: no wave opens" '"routed": false' "$OUT"
OUT=$(rt route_wave "{\"run_id\":\"$RF\",\"candidates\":[{\"task_id\":\"T-2\"},{\"task_id\":\"T-7\"}]}")
check "routed together with its repair, the repair goes alone (both lanes would start from the same head)" '["T-7"]' "$(print -r -- "$OUT" | jq -c .picked)"
FA=$(rt assign_lane_iteration "{\"run_id\":\"$RF\",\"task_id\":\"T-7\"}"); iterfile $(print -r -- "$FA" | jq -r .out_dir) 1 0 f2 nochecks
rt record_lane_iteration "{\"run_id\":\"$RF\",\"lane_id\":\"L-2\"}" >/dev/null; doattest $RF L-2 T-7 FIXED >/dev/null
FB2=$(RTJ $T/rfd '.lanes[]|select(.id=="L-2")|.branch')
FM=$(rt assign_wave_merge "{\"run_id\":\"$RF\"}")
jq -n --arg b1 $FB1 --arg b2 $FB2 '{wave:2,base_sha:"hf1",head_sha:"hf2",merged:[{lane:"L-2",branch:$b2,sha:"mf2"}],already:[{lane:"L-1",branch:$b1}],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$FM" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RF\"}" >/dev/null
rt open_wave_gate "{\"run_id\":\"$RF\"}" >/dev/null; gate_cycle $GF 2; rt record_wave_gate "{\"run_id\":\"$RF\"}" >/dev/null
check "setup: the repair merged and the original branch is superseded" 'true superseded' "$(RTJ $T/rfd '[(.lanes[]|select(.id=="L-2")|.merged|tostring),(.lanes[]|select(.id=="L-1")|.status)]|join(" ")')"
cp $T/rfd/.spec-ralph/tracker.json $T/rf.snap
OUT=$(rt route_wave "{\"run_id\":\"$RF\",\"candidates\":[{\"task_id\":\"T-2\"}]}")
check "once the repair has merged, the dependent is picked" '["T-2"]' "$(print -r -- "$OUT" | jq -c .picked)"
# variants on the wave-2 state (route_wave reads only the tracker): the original branch re-merged ahead of the repair
# and conflicted again, so its lane is still unmerged and a newer repair is open, yet the done repair's lane carries it
jq --arg b $FB1 '(.lanes[]|select(.id=="L-1")|.status)="done" | .task_seq=8 | .tasks += [{id:"T-8",title:"Resolve again",plan_step:"1",step_text:"x",depends_on:[],ac_refs:[],local_checks:[],attest_only:true,status:"pending",source:"merge-conflict",conflict_branch:$b,history:[]}]' $T/rf.snap > $T/rfd/.spec-ralph/tracker.json
check "a done repair whose lane merged lands the prerequisite, whatever else is open on its branch" '["T-2"]' "$(rt route_wave "{\"run_id\":\"$RF\",\"candidates\":[{\"task_id\":\"T-2\"}]}" | jq -c .picked)"
jq --arg b $FB1 '(.lanes[]|select(.id=="L-1")|.status)="done" | (.lanes[]|select(.id=="L-2")|.merged)=false | .task_seq=8 | .tasks += [{id:"T-8",title:"Resolve again",plan_step:"1",step_text:"x",depends_on:[],ac_refs:[],local_checks:[],attest_only:true,status:"pending",source:"merge-conflict",conflict_branch:$b,history:[]}]' $T/rf.snap > $T/rfd/.spec-ralph/tracker.json
jq '(.lanes[]|select(.id=="L-1")|.status)="done" | (.lanes[]|select(.id=="L-2")|.merged)=false' $T/rf.snap > $T/rfd/.spec-ralph/tracker.json
# a branch that failed to merge without conflicting (wave-merge errors[]) gets no repair task; it stays out until a merge takes it
jq '(.lanes[]|select(.id=="L-1")|.status)="done" | (.tasks[]|select(.id=="T-7")|.conflict_branch)="elsewhere"' $T/rf.snap > $T/rfd/.spec-ralph/tracker.json
OUT=$(rt route_wave "{\"run_id\":\"$RF\",\"candidates\":[{\"task_id\":\"T-2\"}]}")
check "a done task whose branch is out with no repair task still holds its dependent" 'T-1 is done but its branch has not merged: no repair task' "$(print -r -- "$OUT" | jq -r '.reasons["T-2"]')"
cp $T/rf.snap $T/rfd/.spec-ralph/tracker.json
rt close_impl_run "{\"run_id\":\"$RF\",\"outcome\":\"aborted\"}" >/dev/null

print "== a prerequisite that failed to merge without a conflict: a merge-only wave retries it =="
# wave-merge puts such a branch in errors[] (e.g. the branch was missing) and no repair task exists; once every
# remaining task depends on it, route_wave with candidates [] must still open a wave whose merge retries it
mres() { # mres <result path> <wave> <head> <merged json> <errors json> [local checks json]
  jq -n --argjson w $2 --arg h $3 --argjson m "$4" --argjson e "$5" --argjson lc "${6:-[]}" '{wave:$w,base_sha:"b",head_sha:$h,merged:$m,already:[],conflicts:[],errors:$e,verification:[],merge_checks:[],local_checks:$lc,all_checks_passed:([$lc[]|select(.exit!=0)]|length==0)}' > $1
}
RM=$(depmk $T/rm routem)
check "an empty candidate list with no branch awaiting a merge is refused, naming what to do" 'no done branch is waiting to merge' "$(rt route_wave "{\"run_id\":\"$RM\",\"candidates\":[]}")"
rt route_wave "{\"run_id\":\"$RM\",\"candidates\":[{\"task_id\":\"T-1\"}]}" >/dev/null
MA=$(rt assign_lane_iteration "{\"run_id\":\"$RM\",\"task_id\":\"T-1\"}"); iterfile $(print -r -- "$MA" | jq -r .out_dir) 1 0 m1 nochecks
rt record_lane_iteration "{\"run_id\":\"$RM\",\"lane_id\":\"L-1\"}" >/dev/null; doattest $RM L-1 T-1 FIXED >/dev/null
MB1=$(RTJ $T/rm '.lanes[]|select(.id=="L-1")|.branch')
MERR="[{\"lane\":\"L-1\",\"branch\":\"$MB1\",\"error\":\"branch does not exist\"}]"
MM=$(rt assign_wave_merge "{\"run_id\":\"$RM\"}")
mres $(print -r -- "$MM" | jq -r .result_path) 1 hm1 '[]' "$MERR"
OUT=$(rt record_wave_merge "{\"run_id\":\"$RM\"}")
check "setup: the branch failed to merge without a conflict and no repair task was made" "branch does not exist []" "$(print -r -- "$OUT" | jq -r '"\(.errors[0].error) \(.new_tasks|tojson)"')"
GM=$(rt open_wave_gate "{\"run_id\":\"$RM\"}" | jq -r .gate_run_id); gate_cycle $GM 1; rt record_wave_gate "{\"run_id\":\"$RM\"}" >/dev/null
OUT=$(rt route_wave "{\"run_id\":\"$RM\",\"candidates\":[{\"task_id\":\"T-2\"}]}")
check "its dependent is not ready: no wave opens" '"routed": false' "$OUT"
check "impl_status names the same call as the next action" "route_wave {\"run_id\":\"$RM\",\"candidates\":[]}" "$(rt impl_status "{\"run_id\":\"$RM\"}" | jq -r '.next[0]')"
check "the recorded merge cannot be re-run (the dead end without a merge-only wave)" 'merge is already recorded' "$(rt assign_wave_merge "{\"run_id\":\"$RM\"}")"
check "…and complete is refused" 'conflicts or errors' "$(rt close_impl_run "{\"run_id\":\"$RM\",\"outcome\":\"complete\"}")"
OUT=$(rt route_wave "{\"run_id\":\"$RM\",\"candidates\":[]}")
check "route_wave with candidates [] opens a merge-only wave" 'true true 2 []' "$(print -r -- "$OUT" | jq -r '"\(.routed) \(.merge_only) \(.wave) \(.picked|tojson)"')"
check "impl_status: the merge-only wave goes straight to assign_wave_merge" 'assign_wave_merge' "$(rt impl_status "{\"run_id\":\"$RM\"}" | jq -r '.next[0]')"
MM=$(rt assign_wave_merge "{\"run_id\":\"$RM\"}")
check "the merge-only wave's merge retries the branch" "$MB1" "$(jq -c '.lanes' $T/rm/.spec-ralph/${RM:2:8}/waves/w2/merge-manifest.json)"
mres $(print -r -- "$MM" | jq -r .result_path) 2 hm2 '[]' "$MERR"
rt record_wave_merge "{\"run_id\":\"$RM\"}" >/dev/null
rt open_wave_gate "{\"run_id\":\"$RM\"}" >/dev/null; gate_cycle $GM 2; rt record_wave_gate "{\"run_id\":\"$RM\"}" >/dev/null
check "a retry that fails again still leaves the merge-only call as the next action" "route_wave {\"run_id\":\"$RM\",\"candidates\":[]}" "$(rt impl_status "{\"run_id\":\"$RM\"}" | jq -r '.next[0]')"
check "a second merge-only wave opens" 'true 3' "$(rt route_wave "{\"run_id\":\"$RM\",\"candidates\":[]}" | jq -r '"\(.merge_only) \(.wave)"')"
MM=$(rt assign_wave_merge "{\"run_id\":\"$RM\"}")
mres $(print -r -- "$MM" | jq -r .result_path) 3 hm3 "[{\"lane\":\"L-1\",\"branch\":\"$MB1\",\"sha\":\"mm3\"}]" '[]'
OUT=$(rt record_wave_merge "{\"run_id\":\"$RM\"}")
check "the cause fixed, the retry merges the branch" 'true' "$(RTJ $T/rm '.lanes[]|select(.id=="L-1")|.merged')"
rt open_wave_gate "{\"run_id\":\"$RM\"}" >/dev/null; gate_cycle $GM 3; rt record_wave_gate "{\"run_id\":\"$RM\"}" >/dev/null
check "nothing left to retry: candidates [] is refused again" 'no done branch is waiting to merge' "$(rt route_wave "{\"run_id\":\"$RM\",\"candidates\":[]}")"
OUT=$(rt route_wave "{\"run_id\":\"$RM\",\"candidates\":[{\"task_id\":\"T-2\"}]}")
check "the dependent is released and picked" '["T-2"]' "$(print -r -- "$OUT" | jq -c .picked)"
check "report: the merge-only waves are marked" '| 2 | (merge-only) |' "$(rt close_impl_run "{\"run_id\":\"$RM\",\"outcome\":\"aborted\"}" >/dev/null; cat $T/rm/.spec-ralph/report.md)"

print "== an AC check waits while a done task delivering it has not landed; a repair lane merges before its original =="
# toy plan: AC-1 is T-1's local check, AC-3 (steps 3, 5) a merge check. Wave 1: T-5 merges, T-3 conflicts, T-1 fails to merge
RN=$(newrun $T/rn waitland)
TN() { jq -r "$1" $T/rn/.spec-ralph/tracker.json; }
rt route_wave "{\"run_id\":\"$RN\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"T-3\"},{\"task_id\":\"T-5\"}]}" >/dev/null
for t in T-1 T-3 T-5; do
  NA=$(rt assign_lane_iteration "{\"run_id\":\"$RN\",\"task_id\":\"$t\"}"); iterfile $(print -r -- "$NA" | jq -r .out_dir) 1 0 n$t nochecks
  rt record_lane_iteration "{\"run_id\":\"$RN\",\"lane_id\":\"$(print -r -- "$NA" | jq -r .lane_id)\"}" >/dev/null; doattest $RN $(print -r -- "$NA" | jq -r .lane_id) $t FIXED >/dev/null
done
NB1=$(TN '.lanes[]|select(.id=="L-1")|.branch'); NB2=$(TN '.lanes[]|select(.id=="L-2")|.branch'); NB3=$(TN '.lanes[]|select(.id=="L-3")|.branch')
NM=$(rt assign_wave_merge "{\"run_id\":\"$RN\"}")
check "setup: wave 1 runs AC-3's merge check (both delivering tasks done, nothing held)" 'test -f cli.py' "$(jq -c '.checks.merge' $T/rn/.spec-ralph/${RN:2:8}/waves/w1/merge-manifest.json)"
jq -n --arg b1 $NB1 --arg b2 $NB2 --arg b3 $NB3 '{wave:1,base_sha:"b",head_sha:"hn1",merged:[{lane:"L-3",branch:$b3,sha:"mn3"}],already:[],conflicts:[{lane:"L-2",branch:$b2,files:["cli.py"]}],errors:[{lane:"L-1",branch:$b1,error:"branch does not exist"}],verification:[],merge_checks:[{ac:"AC-3",cmd:"test -f cli.py",exit:1,timed_out:false,log:"/dev/null"}],local_checks:[{task_id:"T-1",ac:"AC-1",cmd:"test -f add.py",exit:1,timed_out:false,log:"/dev/null"},{task_id:"T-5",ac:"AC-4",cmd:"test -f wire.py",exit:0,timed_out:false,log:"/dev/null"}],all_checks_passed:false}' > $(print -r -- "$NM" | jq -r .result_path)
OUT=$(rt record_wave_merge "{\"run_id\":\"$RN\"}")
check "checks that failed because their done task's branch did not land make no fix task: only the conflict task" '["T-6"]' "$(print -r -- "$OUT" | jq -c .new_tasks)"
check "…they are deferred, naming the unmerged task (merge check and local check)" '[{"ac":"AC-3","waiting_on":["T-3"]},{"ac":"AC-1","waiting_on":["T-1"]}]' "$(print -r -- "$OUT" | jq -c '[.deferred_merge_checks[]|select(.ac=="AC-3" or .ac=="AC-1")|{ac,waiting_on}]')"
GN=$(rt open_wave_gate "{\"run_id\":\"$RN\"}" | jq -r .gate_run_id); gate_cycle $GN 1; rt record_wave_gate "{\"run_id\":\"$RN\"}" >/dev/null
rt route_wave "{\"run_id\":\"$RN\",\"candidates\":[{\"task_id\":\"T-2\"}]}" >/dev/null
NA=$(rt assign_lane_iteration "{\"run_id\":\"$RN\",\"task_id\":\"T-2\"}"); iterfile $(print -r -- "$NA" | jq -r .out_dir) 1 0 n2 nochecks
rt record_lane_iteration "{\"run_id\":\"$RN\",\"lane_id\":\"L-4\"}" >/dev/null; doattest $RN L-4 T-2 FIXED >/dev/null
NM=$(rt assign_wave_merge "{\"run_id\":\"$RN\"}")
check "while T-3's branch is held back (T-6 open), AC-3's merge check is deferred, naming T-3" '{"ac":"AC-3","cmd":"test -f cli.py","waiting_on":["T-3"]}' "$(print -r -- "$NM" | jq -c '.deferred_merge_checks[]|select(.ac=="AC-3")')"
checknot "…and is not run" 'test -f cli.py' "$(jq -c '.checks.merge' $T/rn/.spec-ralph/${RN:2:8}/waves/w2/merge-manifest.json)"
NB4=$(TN '.lanes[]|select(.id=="L-4")|.branch')
jq -n --arg b1 $NB1 --arg b4 $NB4 '{wave:2,base_sha:"hn1",head_sha:"hn2",merged:[{lane:"L-1",branch:$b1,sha:"mn1"},{lane:"L-4",branch:$b4,sha:"mn4"}],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[{task_id:"T-1",ac:"AC-1",cmd:"test -f add.py",exit:0,timed_out:false,log:"/dev/null"}],all_checks_passed:true}' > $(print -r -- "$NM" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RN\"}" >/dev/null
rt open_wave_gate "{\"run_id\":\"$RN\"}" >/dev/null; gate_cycle $GN 2; rt record_wave_gate "{\"run_id\":\"$RN\"}" >/dev/null
rt route_wave "{\"run_id\":\"$RN\",\"candidates\":[{\"task_id\":\"T-6\"}]}" >/dev/null
NA=$(rt assign_lane_iteration "{\"run_id\":\"$RN\",\"task_id\":\"T-6\"}"); iterfile $(print -r -- "$NA" | jq -r .out_dir) 1 0 n6 nochecks
rt record_lane_iteration "{\"run_id\":\"$RN\",\"lane_id\":\"L-5\"}" >/dev/null; doattest $RN L-5 T-6 FIXED >/dev/null
NM=$(rt assign_wave_merge "{\"run_id\":\"$RN\"}")
check "once its repair is done, the repair lane merges before the original branch" '["L-5","L-2"]' "$(jq -c '[.lanes[].id]' $T/rn/.spec-ralph/${RN:2:8}/waves/w3/merge-manifest.json)"
NB5=$(TN '.lanes[]|select(.id=="L-5")|.branch'); NRP=$(print -r -- "$NM" | jq -r .result_path)
cp $T/rn/.spec-ralph/tracker.json $T/rn.snap
w3res() { # w3res <merged json> <already json> <conflicts json> <errors json>
  jq -n --argjson m "$1" --argjson a "$2" --argjson c "$3" --argjson e "$4" '{wave:3,base_sha:"hn2",head_sha:"hn3",merged:$m,already:$a,conflicts:$c,errors:$e,verification:[],merge_checks:[{ac:"AC-3",cmd:"test -f cli.py",exit:(if ($m|length)>0 then 0 else 1 end),timed_out:false,log:"/dev/null"}],local_checks:[],all_checks_passed:(($m|length)>0)}' > $NRP
}
w3res "[{\"lane\":\"L-5\",\"branch\":\"$NB5\",\"sha\":\"mn5\"}]" "[{\"lane\":\"L-2\",\"branch\":\"$NB2\"}]" '[]' '[]'
OUT=$(rt record_wave_merge "{\"run_id\":\"$RN\"}")
check "the repair merged first: the original is already contained and superseded, with no second repair task" 'superseded []' "$(TN '.lanes[]|select(.id=="L-2")|.status') $(print -r -- "$OUT" | jq -c .new_tasks)"
cp $T/rn.snap $T/rn/.spec-ralph/tracker.json
w3res '[]' '[]' "[{\"lane\":\"L-2\",\"branch\":\"$NB2\",\"files\":[\"cli.py\"]}]" "[{\"lane\":\"L-5\",\"branch\":\"$NB5\",\"error\":\"branch does not exist\"}]"
OUT=$(rt record_wave_merge "{\"run_id\":\"$RN\"}")
check "a repair that failed to merge leaves the original conflicting again, but no second repair task is made" '[]' "$(print -r -- "$OUT" | jq -c .new_tasks)"
check "…and AC-3's failing check waits on T-3 instead of becoming a fix task" '["T-3"]' "$(print -r -- "$OUT" | jq -c '.deferred_merge_checks[]|select(.ac=="AC-3")|.waiting_on')"
cp $T/rn.snap $T/rn/.spec-ralph/tracker.json
w3res '[]' '[]' "[{\"lane\":\"L-5\",\"branch\":\"$NB5\",\"files\":[\"cli.py\"]},{\"lane\":\"L-2\",\"branch\":\"$NB2\",\"files\":[\"cli.py\"]}]" '[]'
OUT=$(rt record_wave_merge "{\"run_id\":\"$RN\"}")
check "a repair that conflicted in turn gets its own repair task; the original gets none" "$NB5" "$(TN '[.tasks[]|select(.source=="merge-conflict")|.conflict_branch]|join(" ")') $(print -r -- "$OUT" | jq -r '.new_tasks|length')"
rt open_wave_gate "{\"run_id\":\"$RN\"}" >/dev/null; gate_cycle $GN 3; rt record_wave_gate "{\"run_id\":\"$RN\"}" >/dev/null
check "…the original is held back behind that chain: nothing is offered for a merge-only retry" 'no done branch is waiting to merge' "$(rt route_wave "{\"run_id\":\"$RN\",\"candidates\":[]}")"
rt close_impl_run "{\"run_id\":\"$RN\",\"outcome\":\"aborted\"}" >/dev/null

print "== resolution chains: a resolution pointing at a resolved task is followed to its end (merge checks, findings, dependencies) =="
RCH=$(newrun $T/rch chain); C8=${RCH:2:8}
TCH() { jq -r "$1" $T/rch/.spec-ralph/tracker.json; }
rch() { rt resolve_task "$(jq -nc --arg r $RCH --arg t $1 --arg k $2 --arg by "${3:-}" '{run_id:$r,task_id:$t,resolution:$k,reason:"chain test"} + (if $by=="" then {} else {by_task:$by} end)')"; }
rch T-1 superseded_by T-2 >/dev/null; rch T-2 superseded_by T-4 >/dev/null
OUT=$(rch T-5 superseded_by T-3)
check "an AC delivered by a task resolved to an open task still waits, on that task" 'AC-3 (T-3)' "$(print -r -- "$OUT" | jq -r .note)"
check "impl_status shows where a chain of resolutions ends" '{"task_id":"T-4","status":"pending","state":"open"}' "$(rt impl_status "{\"run_id\":\"$RCH\"}" | jq -c '.tasks[]|select(.id=="T-1")|.resolved_to')"
rt route_wave "{\"run_id\":\"$RCH\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
CA=$(rt assign_lane_iteration "{\"run_id\":\"$RCH\",\"task_id\":\"T-4\"}"); iterfile $(print -r -- "$CA" | jq -r .out_dir) 1 0 c1 nochecks
rt record_lane_iteration "{\"run_id\":\"$RCH\",\"lane_id\":\"L-1\"}" >/dev/null; doattest $RCH L-1 T-4 FIXED >/dev/null
CM=$(rt assign_wave_merge "{\"run_id\":\"$RCH\"}"); CMAN=$T/rch/.spec-ralph/$C8/waves/w1/merge-manifest.json
check "T-1 superseded_by T-2 superseded_by T-4 (done): T-1's acceptance check runs at the merge, and T-2's" '["T-1 test -f add.py","T-2 ! grep -q TODO mul.py"]' "$(jq -c '[.checks.local[]|"\(.task_id) \(.cmd)"]' $CMAN)"
checknot "…the check of a task whose chain ends at an open task does not run yet" 'test -f wire.py' "$(jq -c '.checks.local' $CMAN)"
check "…and its AC's merge check is deferred, waiting on the task at the end of the chain" '[{"ac":"AC-3","cmd":"test -f cli.py","waiting_on":["T-3"]}]' "$(print -r -- "$CM" | jq -c .deferred_merge_checks)"
CB1=$(TCH '.lanes[]|select(.id=="L-1")|.branch')
jq -n --arg b $CB1 '{wave:1,base_sha:"b",head_sha:"hch1",merged:[{lane:"L-1",branch:$b,sha:"m1"}],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[{task_id:"T-1",ac:"AC-1",cmd:"test -f add.py",exit:0,log:"/dev/null"},{task_id:"T-2",ac:"AC-2",cmd:"! grep -q TODO mul.py",exit:0,log:"/dev/null"}],all_checks_passed:true}' > $(print -r -- "$CM" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RCH\"}" >/dev/null
GC=$(rt open_wave_gate "{\"run_id\":\"$RCH\"}" | jq -r .gate_run_id); gate_cycle $GC 1
rt ledger_add "$(jq -nc --arg r $GC '{run_id:$r,severity:"MAJOR",description:"cli prints the wrong usage line",ref:"docs.md:1",fix:"print the real usage",lane:"codex"}')" >/dev/null
rt adjudicate "{\"run_id\":\"$GC\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"evidence\":\"docs.md:1 shows it\"}" >/dev/null
rt record_wave_gate "{\"run_id\":\"$RCH\"}" >/dev/null
CKT=$(TCH '.tasks[]|select(.finding_id=="F-001")|.id')
# the finding's task is handed to plan task T-3, which lists no finding itself
rch $CKT superseded_by T-3 >/dev/null
rt route_wave "{\"run_id\":\"$RCH\",\"candidates\":[{\"task_id\":\"T-3\"}]}" >/dev/null
CA=$(rt assign_lane_iteration "{\"run_id\":\"$RCH\",\"task_id\":\"T-3\"}"); iterfile $(print -r -- "$CA" | jq -r .out_dir) 1 0 c2 nochecks
rt record_lane_iteration "{\"run_id\":\"$RCH\",\"lane_id\":\"L-2\"}" >/dev/null; doattest $RCH L-2 T-3 FIXED >/dev/null
CM=$(rt assign_wave_merge "{\"run_id\":\"$RCH\"}"); CMAN=$T/rch/.spec-ralph/$C8/waves/w2/merge-manifest.json
check "once the task at the end is done, the resolved task's check runs" 'T-5 test -f wire.py' "$(jq -c '[.checks.local[]|"\(.task_id) \(.cmd)"]' $CMAN)"
CB2=$(TCH '.lanes[]|select(.id=="L-2")|.branch')
jq -n --arg b $CB2 '{wave:2,base_sha:"hch1",head_sha:"hch2",merged:[{lane:"L-2",branch:$b,sha:"m2"}],already:[],conflicts:[],errors:[],verification:[],merge_checks:[{ac:"AC-3",cmd:"test -f cli.py",exit:0,log:"/dev/null"}],local_checks:[],all_checks_passed:true}' > $(print -r -- "$CM" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RCH\"}" >/dev/null
G=$(rt open_wave_gate "{\"run_id\":\"$RCH\"}")
check "a finding whose task was superseded by T-3 is carried for attestation once T-3 is done" "[{\"finding_id\":\"F-001\",\"task_id\":\"T-3\",\"title\":\"Write cli\",\"covered_by\":\"$CKT\"}]" "$(print -r -- "$G" | jq -c .carried_findings)"
rt adjudicate "{\"run_id\":\"$GC\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"cycle_fixed\":2,\"force\":true,\"note\":\"T-3 rewrote the cli\"}" >/dev/null
rt attest "{\"run_id\":\"$GC\",\"lane\":\"claude-blind\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"NOT-FIXED\",\"evidence\":\"usage line still wrong\"}]}" >/dev/null
gate_cycle $GC 2
OUT=$(rt record_wave_gate "{\"run_id\":\"$RCH\"}")
check "attested NOT-FIXED: the gate is HELD" '"gate": "HELD"' "$OUT"
check "…the task that took the finding over is reopened instead" '["T-3"]' "$(print -r -- "$OUT" | jq -c .reopened)"
check "…its step now carries the finding it took over" "Also fix this gate finding, which T-3 took over from $CKT:" "$(TCH '.tasks[]|select(.id=="T-3")|.step_text')"
rt route_wave "{\"run_id\":\"$RCH\",\"candidates\":[{\"task_id\":\"T-3\"}]}" >/dev/null
CA=$(rt assign_lane_iteration "{\"run_id\":\"$RCH\",\"task_id\":\"T-3\"}")
check "the reopened task's lane prompt names the inherited finding" 'cli prints the wrong usage line' "$(cat "$(print -r -- "$CA" | jq -r .prompt_file)" 2>&1)"
iterfile $(print -r -- "$CA" | jq -r .out_dir) 1 0 c3 nochecks
rt record_lane_iteration "{\"run_id\":\"$RCH\",\"lane_id\":\"L-3\"}" >/dev/null; doattest $RCH L-3 T-3 FIXED >/dev/null
CM=$(rt assign_wave_merge "{\"run_id\":\"$RCH\"}")
CB3=$(TCH '.lanes[]|select(.id=="L-3")|.branch')
jq -n --arg b $CB3 '{wave:3,base_sha:"hch2",head_sha:"hch3",merged:[{lane:"L-3",branch:$b,sha:"m3"}],already:[],conflicts:[],errors:[],verification:[],merge_checks:[{ac:"AC-3",cmd:"test -f cli.py",exit:0,log:"/dev/null"}],local_checks:[],all_checks_passed:true}' > $(print -r -- "$CM" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RCH\"}" >/dev/null
G=$(rt open_wave_gate "{\"run_id\":\"$RCH\"}")
check "the finding is carried again under its owner" 'F-001 T-3' "$(print -r -- "$G" | jq -r '.carried_findings[]|"\(.finding_id) \(.task_id)"')"
rt adjudicate "{\"run_id\":\"$GC\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"cycle_fixed\":3,\"force\":true,\"note\":\"T-3 fixed the usage line\"}" >/dev/null
rt attest "{\"run_id\":\"$GC\",\"lane\":\"claude-blind\",\"force\":true,\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"ran cli --help: the usage line is right\"}]}" >/dev/null
gate_cycle $GC 3
OUT=$(rt record_wave_gate "{\"run_id\":\"$RCH\"}")
check "attested FIXED under the owner: gate OPEN, no new task" 'OPEN []' "$(print -r -- "$OUT" | jq -r '"\(.gate) \(.new_tasks|tojson)"')"
OUT=$(rt close_impl_run "{\"run_id\":\"$RCH\",\"outcome\":\"complete\"}")
check "the run completes" '"outcome": "complete"' "$OUT"
check "the report says where a chain of resolutions ends" 'T-1 Write add: superseded_by T-2 — chain test (the chain ends at T-4 [done])' "$(cat $T/rch/.spec-ralph/report.md)"

# dependencies (rule-based routing) read a resolved prerequisite through the same chain
RCD=$(depmk $T/rcd chaindep)
rcd() { rt resolve_task "$(jq -nc --arg r $RCD --arg t $1 --arg k $2 --arg by "${3:-}" '{run_id:$r,task_id:$t,resolution:$k,reason:"chain test"} + (if $by=="" then {} else {by_task:$by} end)')"; }
rcd T-1 superseded_by T-3 >/dev/null
OUT=$(rt route_wave "{\"run_id\":\"$RCD\",\"candidates\":[{\"task_id\":\"T-2\"}]}")
check "a dependency superseded_by an open task is not satisfied: the dependent waits on that task" 'not_ready: waits on T-3 (pending; T-1 was resolved to it)' "$(print -r -- "$OUT" | jq -r '.reasons["T-2"]')"
rcd T-3 superseded_by T-4 >/dev/null
check "a second hop is followed too" 'not_ready: waits on T-4 (pending; T-1 was resolved to it)' "$(rt route_wave "{\"run_id\":\"$RCD\",\"candidates\":[{\"task_id\":\"T-2\"}]}" | jq -r '.reasons["T-2"]')"
# T-4 done on a lane whose branch has not merged: the chain ends at a done task that has not landed
jq '(.tasks[]|select(.id=="T-4")|.status)="done" | .lane_seq=1 | .lanes=[{id:"L-1",task_id:"T-4",wave:1,branch:"b4",status:"done",merged:false,iterations:1,current_iter:1,history:[]}]' $T/rcd/.spec-ralph/tracker.json > $T/rcd.tmp && mv $T/rcd.tmp $T/rcd/.spec-ralph/tracker.json
check "a chain that ends at a done task whose branch has not merged still blocks" 'T-4 is done but its branch has not merged' "$(rt route_wave "{\"run_id\":\"$RCD\",\"candidates\":[{\"task_id\":\"T-2\"}]}" | jq -r '.reasons["T-2"]')"
jq '(.lanes[0].merged)=true' $T/rcd/.spec-ralph/tracker.json > $T/rcd.tmp && mv $T/rcd.tmp $T/rcd/.spec-ralph/tracker.json
rcd T-6 landed_by T-4 >/dev/null
OUT=$(rt route_wave "{\"run_id\":\"$RCD\",\"candidates\":[{\"task_id\":\"T-2\"},{\"new\":{\"title\":\"after f\",\"ac_refs\":[],\"rationale\":\"write \`src/h.py\`\",\"depends_on\":[\"T-6\"]}}]}")
check "a proposal cannot depend on a closed task: the refusal names the task that carries its work now" 'new.depends_on names T-6, which is closed (landed_by T-4) and cannot be waited on — depend on T-4, which carries its work now' "$OUT"
OUT=$(rt route_wave "{\"run_id\":\"$RCD\",\"candidates\":[{\"task_id\":\"T-2\"},{\"new\":{\"title\":\"after f\",\"ac_refs\":[],\"rationale\":\"write \`src/h.py\`\",\"depends_on\":[\"T-4\"]}}]}")
check "once the task the dependency was handed to has landed, the dependents start (superseded_by twice, landed_by)" '["T-2","T-7"]' "$(print -r -- "$OUT" | jq -c .picked)"
rt close_impl_run "{\"run_id\":\"$RCD\",\"outcome\":\"aborted\"}" >/dev/null
RCW=$(depmk $T/rcw chainwaive)
rt resolve_task "{\"run_id\":\"$RCW\",\"task_id\":\"T-1\",\"resolution\":\"superseded_by\",\"by_task\":\"T-3\",\"reason\":\"chain test\"}" >/dev/null
rt resolve_task "{\"run_id\":\"$RCW\",\"task_id\":\"T-3\",\"resolution\":\"waived\",\"reason\":\"dropped\"}" >/dev/null
check "a chain that ends at a waived task is a satisfied dependency (nothing more will land)" '["T-2"]' "$(rt route_wave "{\"run_id\":\"$RCW\",\"candidates\":[{\"task_id\":\"T-2\"}]}" | jq -c .picked)"
rt close_impl_run "{\"run_id\":\"$RCW\",\"outcome\":\"aborted\"}" >/dev/null
# a resolution may not close a cycle (its own run: on a server without the check this would skip the task for good)
RCY=$(newrun $T/rcy cyc)
rcy() { rt resolve_task "$(jq -nc --arg r $RCY --arg t $1 --arg by $2 '{run_id:$r,task_id:$t,resolution:"superseded_by",by_task:$by,reason:"cycle test"}')"; }
rcy T-1 T-2 >/dev/null; rcy T-2 T-4 >/dev/null
check "resolve_task refuses a resolution that would close a cycle: the task named is closed, and what it stood for is with this task" 'T-4 cannot be superseded_by T-1: T-1 is closed itself (superseded_by T-2) and holds nothing any more; what it stood for is with T-4 now, so this would be a cycle' "$(rcy T-4 T-1)"
rt close_impl_run "{\"run_id\":\"$RCY\",\"outcome\":\"aborted\"}" >/dev/null

print "== resolve_task against each lane status: only an interrupted lane is retired with its task =="
RRS=$(newrun $T/rrs lanestat)
TRS() { jq -r "$1" $T/rrs/.spec-ralph/tracker.json; }
rrs() { rt resolve_task "$(jq -nc --arg r $RRS --arg t $1 '{run_id:$r,task_id:$t,resolution:"waived",reason:"lane status test"}')"; }
rt route_wave "{\"run_id\":\"$RRS\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"T-2\"},{\"task_id\":\"T-3\"}]}" >/dev/null
rt assign_lane_iteration "{\"run_id\":\"$RRS\",\"task_id\":\"T-1\"}" >/dev/null
SA=$(rt assign_lane_iteration "{\"run_id\":\"$RRS\",\"task_id\":\"T-2\"}"); iterfile $(print -r -- "$SA" | jq -r .out_dir) 1 1 s2
rt record_lane_iteration "{\"run_id\":\"$RRS\",\"lane_id\":\"L-2\"}" >/dev/null
SA=$(rt assign_lane_iteration "{\"run_id\":\"$RRS\",\"task_id\":\"T-3\"}"); iterfile $(print -r -- "$SA" | jq -r .out_dir) 1 0 s3 nochecks
rt record_lane_iteration "{\"run_id\":\"$RRS\",\"lane_id\":\"L-3\"}" >/dev/null
check "setup: one lane running, one between iterations, one awaiting attestation" 'running checking attesting' "$(TRS '[.lanes[].status]|join(" ")')"
check "an active task whose lane is running is refused, pointing at reset_lane" 'reset_lane L-1 first' "$(rrs T-1)"
OUT=$(rrs T-2)
check "an active task whose lane is between iterations (checking) is refused" 'T-2 has lane L-2 in flight (checking)' "$OUT"
OUT=$(rrs T-3)
check "the refusals changed nothing" 'active active active | running checking attesting' "$(TRS '([.tasks[]|select(.id=="T-1" or .id=="T-2" or .id=="T-3")|.status]|join(" ")) + " | " + ([.lanes[].status]|join(" "))')"
rt reset_lane "{\"run_id\":\"$RRS\",\"lane_id\":\"L-1\"}" >/dev/null
OUT=$(rrs T-1)
check "after reset_lane the running lane is interrupted: the task resolves and the lane is retired" '"retired_lane": "L-1"' "$OUT"
OUT=$(rt reset_lane "{\"run_id\":\"$RRS\",\"lane_id\":\"L-2\"}")
check "reset_lane on a lane between iterations returns it and its task to routing" 'returned returned' "$(print -r -- "$OUT" | jq -r '"\(.status) \(.task_status)"')"
check "…then the returned task resolves, with no lane left to retire" 'skipped null' "$(rrs T-2 | jq -r '"\(.status) \(.retired_lane // null)"')"
OUT=$(rt reset_lane "{\"run_id\":\"$RRS\",\"lane_id\":\"L-3\"}")
check "reset_lane on a lane awaiting attestation does the same" 'returned returned' "$(print -r -- "$OUT" | jq -r '"\(.status) \(.task_status)"')"
check "…an attestation that arrives afterwards is refused" 'no attestation in flight' "$(rt record_lane_attest "{\"run_id\":\"$RRS\",\"lane_id\":\"L-3\"}")"
check "…and the task can run again in a new lane that continues from the branch" "$(TRS '.lanes[]|select(.id=="L-3")|.branch')" "$(rt assign_lane_iteration "{\"run_id\":\"$RRS\",\"task_id\":\"T-3\"}" | jq -r .start_from)"
rt close_impl_run "{\"run_id\":\"$RRS\",\"outcome\":\"aborted\"}" >/dev/null

print "== lanes A and B meet: an empty-diff return against the rule that a dependency must have landed =="
RME=$(depmk $T/rme meet)
rt route_wave "{\"run_id\":\"$RME\",\"candidates\":[{\"task_id\":\"T-1\"}]}" >/dev/null
MEA=$(rt assign_lane_iteration "{\"run_id\":\"$RME\",\"task_id\":\"T-1\"}")
jq -n '{iter:1,executor_exit:0,committed:false,base_sha:"b",head_sha:"b",setup:[],checks:[{ac:"AC-1",cmd:"test -f src/a.py",exit:0,timed_out:false,log:"/dev/null"}],all_passed:true,changed_files:[],check_inputs_modified:[],test_files_changed:{modified:[],deleted:[],added:[]}}' > $(print -r -- "$MEA" | jq -r .out_dir)/result.json
check "setup: the lane's diff is empty, so the task is returned (not done)" '"task_status": "returned"' "$(rt record_lane_iteration "{\"run_id\":\"$RME\",\"lane_id\":\"L-1\"}")"
MEM=$(rt assign_wave_merge "{\"run_id\":\"$RME\"}")
mres $(print -r -- "$MEM" | jq -r .result_path) 1 hme1 '[]' '[]'
rt record_wave_merge "{\"run_id\":\"$RME\"}" >/dev/null
GME=$(rt open_wave_gate "{\"run_id\":\"$RME\"}" | jq -r .gate_run_id); gate_cycle $GME 1; rt record_wave_gate "{\"run_id\":\"$RME\"}" >/dev/null
OUT=$(rt route_wave "{\"run_id\":\"$RME\",\"candidates\":[{\"task_id\":\"T-2\"}]}")
check "a dependent waits on the returned task as on any open task (it is not a done-but-unmerged branch)" 'not_ready: waits on T-1 (returned)' "$(print -r -- "$OUT" | jq -r '.reasons["T-2"]')"
rt resolve_task "{\"run_id\":\"$RME\",\"task_id\":\"T-1\",\"resolution\":\"on_base\",\"reason\":\"src/a.py is on main\"}" >/dev/null
check "resolved on_base, the dependency is satisfied: the code is on the base every lane starts from" '["T-2"]' "$(rt route_wave "{\"run_id\":\"$RME\",\"candidates\":[{\"task_id\":\"T-2\"}]}" | jq -c .picked)"
rt close_impl_run "{\"run_id\":\"$RME\",\"outcome\":\"aborted\"}" >/dev/null

# a resolved merge-conflict task: the branch it repaired is retired, and the original task's work lands with
# whatever the repair was resolved to (not "landed" just because its lane is superseded)
RMC=$(depmk $T/rmc meetc)
rt route_wave "{\"run_id\":\"$RMC\",\"candidates\":[{\"task_id\":\"T-1\"}]}" >/dev/null
MCA=$(rt assign_lane_iteration "{\"run_id\":\"$RMC\",\"task_id\":\"T-1\"}"); iterfile $(print -r -- "$MCA" | jq -r .out_dir) 1 0 mc1 nochecks
rt record_lane_iteration "{\"run_id\":\"$RMC\",\"lane_id\":\"L-1\"}" >/dev/null; doattest $RMC L-1 T-1 FIXED >/dev/null
MCB=$(RTJ $T/rmc '.lanes[0].branch')
MCM=$(rt assign_wave_merge "{\"run_id\":\"$RMC\"}")
jq -n --arg b $MCB '{wave:1,base_sha:"b",head_sha:"hmc1",merged:[],already:[],conflicts:[{lane:"L-1",branch:$b,files:["src/a.py"]}],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$MCM" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RMC\"}" >/dev/null
GMC=$(rt open_wave_gate "{\"run_id\":\"$RMC\"}" | jq -r .gate_run_id); gate_cycle $GMC 1; rt record_wave_gate "{\"run_id\":\"$RMC\"}" >/dev/null
rt resolve_task "{\"run_id\":\"$RMC\",\"task_id\":\"T-7\",\"resolution\":\"superseded_by\",\"by_task\":\"T-3\",\"reason\":\"T-3 rewrites src/a.py anyway\"}" >/dev/null
check "resolving a merge-conflict task retires the branch it repaired, recording which task did" 'superseded T-7' "$(RTJ $T/rmc '.lanes[0]|"\(.status) \(.superseded_task)"')"
OUT=$(rt route_wave "{\"run_id\":\"$RMC\",\"candidates\":[{\"task_id\":\"T-2\"},{\"task_id\":\"T-4\"}]}")
check "…the original task, whose branch never landed, is closed with its repair, in favour of the same task" 'skipped superseded_by T-3 true T-7' "$(RTJ $T/rmc '.tasks[]|select(.id=="T-1")|"\(.status) \(.resolution.kind) \(.resolution.by_task) \(.resolution.auto) \(.resolution.with)"')"
check "…so its dependent now waits on that task" 'not_ready: waits on T-3 (pending; T-1 was resolved to it)' "$(print -r -- "$OUT" | jq -r '.reasons["T-2"]')"
MCA=$(rt assign_lane_iteration "{\"run_id\":\"$RMC\",\"task_id\":\"T-4\"}"); iterfile $(print -r -- "$MCA" | jq -r .out_dir) 1 0 mc2 nochecks
rt record_lane_iteration "{\"run_id\":\"$RMC\",\"lane_id\":\"L-2\"}" >/dev/null; doattest $RMC L-2 T-4 FIXED >/dev/null
MCM=$(rt assign_wave_merge "{\"run_id\":\"$RMC\"}")
mres $(print -r -- "$MCM" | jq -r .result_path) 2 hmc2 "[{\"lane\":\"L-2\",\"branch\":\"$(RTJ $T/rmc '.lanes[1].branch')\",\"sha\":\"m2\"}]" '[]' '[{"task_id":"T-1","ac":"AC-1","cmd":"test -f src/a.py","exit":1,"log":"/dev/null"},{"task_id":"T-4","ac":"AC-4","cmd":"test -f src/d.py","exit":0,"log":"/dev/null"}]'
OUT=$(rt record_wave_merge "{\"run_id\":\"$RMC\"}")
check "…and the original task's failing acceptance check waits for that task instead of becoming a fix task" '[{"ac":"AC-1","cmd":"test -f src/a.py","waiting_on":["T-3"]}] []' "$(print -r -- "$OUT" | jq -r '"\(.deferred_merge_checks|tojson) \(.new_tasks|tojson)"')"
rt close_impl_run "{\"run_id\":\"$RMC\",\"outcome\":\"aborted\"}" >/dev/null

print "== every task resolved: a wave without lanes verifies the run, its gate needs no review, next[] always names an accepted call =="
# drive <run id> <repo> <merge fn> [stop: prefix of a next[0] hint]: follow impl_status next[0], and nothing else, until
# the run is closed. Every call it names must be accepted (the property under test). DRIVE_LOG lists the tools called,
# DRIVE_ERR says what went wrong, DRIVE_ASSIGN is the last assign_wave_merge result (for <merge fn> <run id> <repo>).
drive() {
  local rid=$1 repo=$2 mfn=$3 stop=${4:-} n=0 nx out tool tj=$2/.spec-ralph/tracker.json
  DRIVE_LOG=(); DRIVE_ERR=""
  while (( n++ < 30 )); do
    nx=$(rt impl_status "{\"run_id\":\"$rid\"}" | jq -r '.next[0] // "(none)"')
    [[ -n $stop && $nx == ${stop}* ]] && return 0
    case $nx in
      'route_wave {'*) tool=route_wave; out=$(rt route_wave "$(print -r -- "$nx" | sed -E 's/^route_wave (\{[^}]*\}).*/\1/')") ;;
      assign_wave_merge*) tool=assign_wave_merge; out=$(rt assign_wave_merge "{\"run_id\":\"$rid\"}"); DRIVE_ASSIGN=$out ;;
      'run the wave-merge command'*) tool=record_wave_merge; $mfn $rid $repo; out=$(rt record_wave_merge "{\"run_id\":\"$rid\"}") ;;
      open_wave_gate*) tool=open_wave_gate; out=$(rt open_wave_gate "{\"run_id\":\"$rid\"}") ;;
      'record_wave_gate ('*) tool=record_wave_gate; out=$(rt record_wave_gate "{\"run_id\":\"$rid\"}") ;;
      'land carried_findings'*) tool=gate+record_wave_gate; gate_cycle $(jq -r .gate_run_id $tj) $(jq -r '.waves[-1].gate_cycle' $tj); out=$(rt record_wave_gate "{\"run_id\":\"$rid\"}") ;;
      'close_impl_run outcome=complete') tool=close_impl_run; out=$(rt close_impl_run "{\"run_id\":\"$rid\",\"outcome\":\"complete\"}") ;;
      *) DRIVE_ERR="next[0] names no exact call: $nx"; return 1 ;;
    esac
    if [[ $out == (TOOL|JSONRPC)-ERROR* || -z $out ]]; then DRIVE_ERR="$tool was refused: ${out:0:300} (next[0]: ${nx:0:200})"; return 1; fi
    DRIVE_LOG+=($tool)
    [[ $tool == close_impl_run ]] && return 0
  done
  DRIVE_ERR="not closed after 30 steps"; return 1
}
# a wave merge that lands nothing and passes every check its manifest lists: the head stays where the wave started
fakemerge() {
  local tj=$2/.spec-ralph/tracker.json
  jq --arg b "$(jq -r '.waves[-1].base_sha' $tj)" '{wave, base_sha:$b, head_sha:$b, merged:[], already:[], conflicts:[], errors:[], verification:[.checks.verification[]|{cmd,exit:0,log:"/dev/null"}], merge_checks:[.checks.merge[]|{ac,cmd,exit:0,log:"/dev/null"}], local_checks:[.checks.local[]|{task_id,ac,cmd,exit:0,log:"/dev/null"}], all_checks_passed:true}' \
    "$(jq -r '.waves[-1].merge_assigned.manifest_file' $tj)" > "$(jq -r '.waves[-1].merge_assigned.result_path' $tj)"
}
realmerge() { runcmd true "$DRIVE_ASSIGN"; }   # the real wave-merge runner
rsall() { # rsall <run id> <resolution> <task ids...>
  local rid=$1 k=$2 t; shift 2
  for t in "$@"; do rt resolve_task "{\"run_id\":\"$rid\",\"task_id\":\"$t\",\"resolution\":\"$k\",\"reason\":\"verification wave test\"}" >/dev/null; done
}
nx0() { rt impl_status "{\"run_id\":\"$1\"}" | jq -r '.next[0]'; }
SEQ_NOREVIEW='route_wave assign_wave_merge record_wave_merge open_wave_gate record_wave_gate close_impl_run'

# A. every task resolved on_base before any wave; the repo really holds the work, and the real runner checks it
RVA=$T/rva; mkrepo $RVA
print 'def add(a, b): return a + b' > $RVA/add.py; print 'def mul(a, b): return a * b' > $RVA/mul.py; print cli > $RVA/cli.py; print wire > $RVA/wire.py
git -C $RVA add -A; git -C $RVA commit -qm 'the work is on the base'
mkplan $T/plans/va.plan.md "APPROVED by user on 2026-11-09"
VA=$(rt create_impl_run "$(jq -nc --arg p $T/plans/va.plan.md --arg r $RVA --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe,setup_cmds:[]}')" | jq -r .run_id)
rsall $VA on_base T-1 T-2 T-3 T-4
OUT=$(rt resolve_task "{\"run_id\":\"$VA\",\"task_id\":\"T-5\",\"resolution\":\"on_base\",\"reason\":\"verification wave test\"}")
check "resolving the last open task names the call that verifies the run" "no task is open now: the next wave merge verifies the resolved tasks (impl_status next[] names the call: route_wave {\"run_id\":\"$VA\",\"candidates\":[]})" "$(print -r -- "$OUT" | jq -r .note)"
check "no wave yet and no open task: next[0] is the exact call that opens a verification wave" "route_wave {\"run_id\":\"$VA\",\"candidates\":[]} opens a verification wave: no task is open and every task was resolved before any wave ran" "$(nx0 $VA)"
check "…complete is refused until then, naming the same call" "every task was resolved before any wave ran, so the run has not been verified in its current state — route_wave {\"run_id\":\"$VA\",\"candidates\":[]}" "$(rt close_impl_run "{\"run_id\":\"$VA\",\"outcome\":\"complete\"}")"
drive $VA $RVA realmerge
check "all tasks resolved before wave 1: next[0] alone drives the run to complete" 'ok' "${DRIVE_ERR:-ok}"
check "…through a verification wave, its merge and a gate without review lanes" "$SEQ_NOREVIEW" "${(j: :)DRIVE_LOG}"
TVA() { jq -r "$1" $RVA/.spec-ralph/tracker.json; }
VMAN=$(TVA '.waves[0].merge_assigned.manifest_file')
check "…and runs the resolved tasks' acceptance checks" '["T-1 test -f add.py","T-2 ! grep -q TODO mul.py","T-5 test -f wire.py"]' "$(jq -c '[.checks.local[]|"\(.task_id) \(.cmd)"]' $VMAN)"
check "…which the real runner ran on the integration head, and they passed" 'true 0 0 0' "$(TVA '.waves[0].merge|"\(.all_checks_passed) \([.local_checks[]|select(.exit!=0)]|length) \([.merge_checks[]|select(.exit!=0)]|length) \([.verification[]|select(.exit!=0)]|length)"')"
check "the gate is an explicit no-review outcome: scope none, no cycle, OPEN" 'none null OPEN' "$(TVA '.waves[0]|"\(.gate_scope.scope) \(.gate.cycle) \(.gate.status)"')"
check "…and no gate run was created (no paid lane, no cycle)" 'null 0' "$(TVA .gate_run_id) $(rt list_runs '{"include_hidden":true}' | jq "[.runs[]|select(.name==\"spec-ralph-gate-$VA\")]|length")"

# B. a wave ran, then every remaining task was resolved: the latest merge did not cover them
VB=$(newrun $T/rvb vb); TVB() { jq -r "$1" $T/rvb/.spec-ralph/tracker.json; }
rt route_wave "{\"run_id\":\"$VB\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
BA=$(rt assign_lane_iteration "{\"run_id\":\"$VB\",\"task_id\":\"T-4\"}"); iterfile $(print -r -- "$BA" | jq -r .out_dir) 1 0 vb1 nochecks
rt record_lane_iteration "{\"run_id\":\"$VB\",\"lane_id\":\"L-1\"}" >/dev/null; doattest $VB L-1 T-4 FIXED >/dev/null
BM=$(rt assign_wave_merge "{\"run_id\":\"$VB\"}")
mres $(print -r -- "$BM" | jq -r .result_path) 1 hvb1 "[{\"lane\":\"L-1\",\"branch\":\"$(TVB '.lanes[0].branch')\",\"sha\":\"m1\"}]" '[]'
rt record_wave_merge "{\"run_id\":\"$VB\"}" >/dev/null
GB=$(rt open_wave_gate "{\"run_id\":\"$VB\"}" | jq -r .gate_run_id); gate_cycle $GB 1; rt record_wave_gate "{\"run_id\":\"$VB\"}" >/dev/null
check "open tasks remain: an empty candidate list is still refused, naming them" 'no done branch is waiting to merge and 4 task(s) are still open (T-1 pending, T-2 pending, T-3 pending, T-5 pending)' "$(rt route_wave "{\"run_id\":\"$VB\",\"candidates\":[]}")"
rsall $VB on_base T-1 T-2; rsall $VB waived T-3 T-5
check "all resolved after wave 1: next[0] is the exact verification call, naming the tasks the merge did not cover" "route_wave {\"run_id\":\"$VB\",\"candidates\":[]} opens a verification wave: no task is open and T-1, T-2, T-3, T-5 were resolved after the wave 1 merge was assigned" "$(nx0 $VB)"
check "…complete is refused: the run is unverified" 'T-1, T-2, T-3, T-5 were resolved after the wave 1 merge was assigned, so the run has not been verified in its current state' "$(rt close_impl_run "{\"run_id\":\"$VB\",\"outcome\":\"complete\"}")"
drive $VB $T/rvb fakemerge
check "all tasks resolved after wave 1: next[0] alone drives the run to complete" 'ok' "${DRIVE_ERR:-ok}"
check "the verification merge runs the on_base tasks' checks, not the waived task's" '["T-1 test -f add.py","T-2 ! grep -q TODO mul.py"]' "$(jq -c '[.checks.local[]|"\(.task_id) \(.cmd)"]' $(TVB '.waves[1].merge_assigned.manifest_file'))"
check "its gate records the standing verdict of the last cycle, with no new cycle and no lane" '{"cycle":1,"status":"OPEN","no_review":true} 1' "$(rt impl_status "{\"run_id\":\"$VB\"}" | jq -c '.waves[1].gate') $(jq -r .cycle $T/rvb/.spec-ralph/$(TVB .run8)/gate/review-run/tracker.json)"

# C. resolved tasks plus a branch that failed to merge: the retry fails once more (no paid gate), then lands
VC=$(newrun $T/rvc vc); TVC() { jq -r "$1" $T/rvc/.spec-ralph/tracker.json; }
rt route_wave "{\"run_id\":\"$VC\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
BA=$(rt assign_lane_iteration "{\"run_id\":\"$VC\",\"task_id\":\"T-4\"}"); iterfile $(print -r -- "$BA" | jq -r .out_dir) 1 0 vc1 nochecks
rt record_lane_iteration "{\"run_id\":\"$VC\",\"lane_id\":\"L-1\"}" >/dev/null; doattest $VC L-1 T-4 FIXED >/dev/null
VCB=$(TVC '.lanes[0].branch'); VCERR="[{\"lane\":\"L-1\",\"branch\":\"$VCB\",\"error\":\"branch does not exist\"}]"
BM=$(rt assign_wave_merge "{\"run_id\":\"$VC\"}"); mres $(print -r -- "$BM" | jq -r .result_path) 1 hvc1 '[]' "$VCERR"
rt record_wave_merge "{\"run_id\":\"$VC\"}" >/dev/null
GC2=$(rt open_wave_gate "{\"run_id\":\"$VC\"}" | jq -r .gate_run_id); gate_cycle $GC2 1; rt record_wave_gate "{\"run_id\":\"$VC\"}" >/dev/null
rsall $VC waived T-1 T-2 T-3 T-5
check "resolved tasks plus a failed merge: next[0] is the one call that retries the branch and verifies" "route_wave {\"run_id\":\"$VC\",\"candidates\":[]} opens a merge-only wave whose merge retries L-1 (T-4)" "$(nx0 $VC)"
VCN=0
cmerge() { # the first retry fails again and lands nothing; the second merges the branch
  local tj=$2/.spec-ralph/tracker.json res; res=$(jq -r '.waves[-1].merge_assigned.result_path' $tj)
  if (( ++VCN == 1 )); then jq -n --argjson w "$(jq '.waves[-1].n' $tj)" --arg b "$(jq -r '.waves[-1].base_sha' $tj)" --argjson e "$VCERR" '{wave:$w,base_sha:$b,head_sha:$b,merged:[],already:[],conflicts:[],errors:$e,verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $res
  else mres $res $(jq '.waves[-1].n' $tj) hvc3 "[{\"lane\":\"L-1\",\"branch\":\"$VCB\",\"sha\":\"m3\"}]" '[]'; fi
}
drive $VC $T/rvc cmerge
check "resolved tasks plus one failed merge: next[0] alone drives the run to complete" 'ok' "${DRIVE_ERR:-ok}"
check "…a retry that fails again gets a gate without review lanes, the one that lands gets a real cycle" 'route_wave assign_wave_merge record_wave_merge open_wave_gate record_wave_gate route_wave assign_wave_merge record_wave_merge open_wave_gate gate+record_wave_gate close_impl_run' "${(j: :)DRIVE_LOG}"

# D. a chain of three resolutions, all before any wave
VD=$(newrun $T/rvd vd); TVD() { jq -r "$1" $T/rvd/.spec-ralph/tracker.json; }
rvd() { rt resolve_task "$(jq -nc --arg r $VD --arg t $1 --arg k $2 --arg by "${3:-}" '{run_id:$r,task_id:$t,resolution:$k,reason:"chain"} + (if $by=="" then {} else {by_task:$by} end)')" >/dev/null; }
rvd T-1 superseded_by T-2; rvd T-2 superseded_by T-3; rvd T-3 on_base
check "a closed task cannot take a task over (it holds nothing): the refusal says how it was closed" 'T-5 cannot be superseded_by T-3: T-3 is closed itself (on_base) and holds nothing any more — name a task that is open or done, or resolve T-5 on_base / waived' "$(rt resolve_task "{\"run_id\":\"$VD\",\"task_id\":\"T-5\",\"resolution\":\"superseded_by\",\"by_task\":\"T-3\",\"reason\":\"chain\"}")"
rvd T-5 superseded_by T-4; rvd T-4 waived
drive $VD $T/rvd fakemerge close_impl_run
check "a chain of three resolutions: next[0] drives the run up to the close" 'ok route_wave assign_wave_merge record_wave_merge open_wave_gate record_wave_gate' "${DRIVE_ERR:-ok} ${(j: :)DRIVE_LOG}"
check "…the verification merge runs the checks that ended with the run (T-1 -> T-2 -> T-3 on_base), not the one that was waived (T-5 -> T-4 waived)" '["T-1 test -f add.py","T-2 ! grep -q TODO mul.py"]' "$(jq -c '[.checks.local[]|"\(.task_id) \(.cmd)"]' $(TVD '.waves[0].merge_assigned.manifest_file'))"
check "…verified now: another empty wave is refused, pointing at next[]" 'a wave without lanes has nothing to do' "$(rt route_wave "{\"run_id\":\"$VD\",\"candidates\":[]}")"
drive $VD $T/rvd fakemerge

# E. the standing verdict still holds a no-review wave, and a carried finding still gets a cycle
VE=$(newrun $T/rve ve); TVE() { jq -r "$1" $T/rve/.spec-ralph/tracker.json; }
rt route_wave "{\"run_id\":\"$VE\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
BA=$(rt assign_lane_iteration "{\"run_id\":\"$VE\",\"task_id\":\"T-4\"}"); iterfile $(print -r -- "$BA" | jq -r .out_dir) 1 0 ve1 nochecks
rt record_lane_iteration "{\"run_id\":\"$VE\",\"lane_id\":\"L-1\"}" >/dev/null; doattest $VE L-1 T-4 FIXED >/dev/null
BM=$(rt assign_wave_merge "{\"run_id\":\"$VE\"}")
mres $(print -r -- "$BM" | jq -r .result_path) 1 hve1 "[{\"lane\":\"L-1\",\"branch\":\"$(TVE '.lanes[0].branch')\",\"sha\":\"m1\"}]" '[]'
rt record_wave_merge "{\"run_id\":\"$VE\"}" >/dev/null
GE=$(rt open_wave_gate "{\"run_id\":\"$VE\"}" | jq -r .gate_run_id); gate_cycle $GE 1
rt ledger_add "$(jq -nc --arg r $GE '{run_id:$r,severity:"MAJOR",description:"docs name the wrong function",ref:"docs.md:1",fix:"name add()",lane:"codex"}')" >/dev/null
rt adjudicate "{\"run_id\":\"$GE\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"evidence\":\"docs.md:1 shows it\"}" >/dev/null
rt record_wave_gate "{\"run_id\":\"$VE\"}" >/dev/null
EKT=$(TVE '.tasks[]|select(.finding_id=="F-001")|.id')
rsall $VE waived T-1 T-2 T-3 T-5 $EKT
drive $VE $T/rve fakemerge 'record_wave_gate ('
check "a waived finding task: the verification wave still reaches a gate with nothing to review" 'ok route_wave assign_wave_merge record_wave_merge open_wave_gate' "${DRIVE_ERR:-ok} ${(j: :)DRIVE_LOG}"
OUT=$(rt record_wave_gate "{\"run_id\":\"$VE\"}")
check "…but no review does not mean OPEN: the gate run's standing verdict holds it" 'HELD' "$(print -r -- "$OUT" | jq -r .gate)"
check "…and the finding nobody owns any more gets work again" "[\"F-001 $EKT waived\"]" "$(print -r -- "$OUT" | jq -c '[.replaced_skipped[]|"\(.finding_id) \(.skipped_task) \(.resolution)"]')"
EKT2=$(print -r -- "$OUT" | jq -r '.new_tasks[0]')
check "…so next[] is ordinary routing again" 'route_wave with returned/merge/verification/gate tasks' "$(nx0 $VE)"
rsall $VE on_base $EKT2
drive $VE $T/rve fakemerge 'land carried_findings'
check "the replacement resolved on_base: another verification wave, driven by next[0] up to its gate" 'ok route_wave assign_wave_merge record_wave_merge open_wave_gate' "${DRIVE_ERR:-ok} ${(j: :)DRIVE_LOG}"
G=$(rt open_wave_gate "{\"run_id\":\"$VE\"}")
check "a wave that landed nothing but carries a finding claimed fixed opens a cycle: light, the verify lane alone" 'light 2 ["codex"]' "$(print -r -- "$G" | jq -r '"\(.gate_scope.scope) \(.cycle) \([.gate_lanes[].lane]|tojson)"')"
rt close_impl_run "{\"run_id\":\"$VE\",\"outcome\":\"aborted\"}" >/dev/null

print "== hand-over: what a closed task held goes to the task it was closed for, to the run, or to the waived list (AB-r1 1-4) =="
# inv <repo>: the state invariants of impl-invariants.mjs on the run's tracker ("ok", or the violations)
inv() { "$NODE" --input-type=module -e 'import fs from "node:fs"; const { checkInvariants } = await import(process.argv[2]); const v = checkInvariants(JSON.parse(fs.readFileSync(process.argv[1], "utf8"))); console.log(v.length ? v.join("; ") : "ok");' $1/.spec-ralph/tracker.json $TD/impl-invariants.mjs; }
rsx() { rt resolve_task "$(jq -nc --arg r $1 --arg t $2 --arg k $3 --arg by "${4:-}" '{run_id:$r,task_id:$t,resolution:$k,reason:"hand-over test"} + (if $by=="" then {} else {by_task:$by} end)')"; }
hlane() { # hlane <run> <task> <lane> <head>: one passing iteration, attested FIXED
  local a; a=$(rt assign_lane_iteration "{\"run_id\":\"$1\",\"task_id\":\"$2\"}"); iterfile $(print -r -- "$a" | jq -r .out_dir) 1 0 $4 nochecks
  rt record_lane_iteration "{\"run_id\":\"$1\",\"lane_id\":\"$3\"}" >/dev/null; doattest $1 $3 $2 FIXED >/dev/null
}

# AB-r1 1: a task resolved after the latest merge was assigned is a change no merge has run with. Complete is
# refused and not offered, whatever else is open (it used to depend on no task being open)
H1=$(depmk $T/h1 handone)
rt route_wave "{\"run_id\":\"$H1\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
hlane $H1 T-4 L-1 h1a
HM=$(rt assign_wave_merge "{\"run_id\":\"$H1\"}")
mres $(print -r -- "$HM" | jq -r .result_path) 1 hh1 "[{\"lane\":\"L-1\",\"branch\":\"$(RTJ $T/h1 '.lanes[0].branch')\",\"sha\":\"m1\"}]" '[]'
rt record_wave_merge "{\"run_id\":\"$H1\"}" >/dev/null
GH1=$(rt open_wave_gate "{\"run_id\":\"$H1\"}" | jq -r .gate_run_id); gate_cycle $GH1 1; rt record_wave_gate "{\"run_id\":\"$H1\"}" >/dev/null
rsx $H1 T-6 on_base >/dev/null
ST1=$(rt impl_status "{\"run_id\":\"$H1\"}")
checknot "a task resolved after a clean merge while other tasks are open: complete is not offered" 'outcome=complete' "$(print -r -- "$ST1" | jq -c .next)"
check "…the board says what no merge has run with" '["T-6 was resolved on_base"]' "$(print -r -- "$ST1" | jq -c .unverified)"
check "…next[0] is the exact call that routes what can start now" "route_wave {\"run_id\":\"$H1\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"T-3\"}]} " "$(print -r -- "$ST1" | jq -r '.next[0]')"
check "…complete is refused, naming the change and the call" 'complete refused: T-6 was resolved after the wave 1 merge was assigned, so the run has not been verified in its current state — route the open tasks (route_wave {' "$(rt close_impl_run "{\"run_id\":\"$H1\",\"outcome\":\"complete\"}")"
check "the on_base task's acceptance check is the run's now" '[{"ac":"AC-6","cmd":"test -f src/f.py","from":"T-6"}]' "$(print -r -- "$ST1" | jq -c .run_checks)"
OUT=$(rt route_wave "$(print -r -- "$ST1" | jq -r '.next[0]' | sed -E 's/^route_wave (.*\]\}) — .*$/\1/')")
check "the call next[0] names is accepted as written (T-3 shares a file with T-1 and waits)" '["T-1"]' "$(print -r -- "$OUT" | jq -c .picked)"
hlane $H1 T-1 L-2 h1b
HM=$(rt assign_wave_merge "{\"run_id\":\"$H1\"}")
check "the routed wave's merge runs the check the run holds" '["T-1 test -f src/a.py","T-4 test -f src/d.py","T-6 test -f src/f.py"] run' "$(jq -r '"\([.checks.local[]|"\(.task_id) \(.cmd)"]|tojson) \(.checks.local[]|select(.task_id=="T-6")|.held_by)"' $(print -r -- "$HM" | jq -r .manifest_file))"
mres $(print -r -- "$HM" | jq -r .result_path) 2 hh2 "[{\"lane\":\"L-2\",\"branch\":\"$(RTJ $T/h1 '.lanes[1].branch')\",\"sha\":\"m2\"}]" '[]'
rt record_wave_merge "{\"run_id\":\"$H1\"}" >/dev/null
rt open_wave_gate "{\"run_id\":\"$H1\"}" >/dev/null; gate_cycle $GH1 2; rt record_wave_gate "{\"run_id\":\"$H1\"}" >/dev/null
ST1=$(rt impl_status "{\"run_id\":\"$H1\"}")
check "that merge ran with the resolution: nothing is unverified" '[]' "$(print -r -- "$ST1" | jq -c .unverified)"
checknot "complete is still not offered: tasks are open" 'outcome=complete' "$(print -r -- "$ST1" | jq -c .next)"
check "…and refused, naming them" 'complete refused: 3 task(s) are still open (T-2 pending, T-3 pending, T-5 pending): route them, or resolve_task what will not run' "$(rt close_impl_run "{\"run_id\":\"$H1\",\"outcome\":\"complete\"}")"
check "the state invariants hold" 'ok' "$(inv $T/h1)"
rt close_impl_run "{\"run_id\":\"$H1\",\"outcome\":\"aborted\"}" >/dev/null

# AB-r1 2: the repair of a conflicting branch closed in favour of another task. The branch is retired, the task it
# belonged to is closed with the repair, and the AC that branch was to deliver waits on the task that took over
H2=$(newrun $T/h2 handtwo)
rt route_wave "{\"run_id\":\"$H2\",\"candidates\":[{\"task_id\":\"T-3\"}]}" >/dev/null
hlane $H2 T-3 L-1 h2a
H2B=$(RTJ $T/h2 '.lanes[0].branch')
HM=$(rt assign_wave_merge "{\"run_id\":\"$H2\"}")
jq -n --arg b $H2B '{wave:1,base_sha:"b",head_sha:"hh21",merged:[],already:[],conflicts:[{lane:"L-1",branch:$b,files:["cli.py"]}],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$HM" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$H2\"}" >/dev/null
GH2=$(rt open_wave_gate "{\"run_id\":\"$H2\"}" | jq -r .gate_run_id); gate_cycle $GH2 1; rt record_wave_gate "{\"run_id\":\"$H2\"}" >/dev/null
rsx $H2 T-5 waived >/dev/null   # AC-3 is then delivered by T-3 alone, whose branch conflicted (repair: T-6)
OUT=$(rsx $H2 T-6 superseded_by T-1)
check "a conflict repair resolved in favour of an open task: the AC its branch was to deliver waits on that task" '[{"ac":"AC-3","cmd":"test -f cli.py","waiting_on":["T-1"]}]' "$(print -r -- "$OUT" | jq -c .still_deferred_merge_checks)"
check "…the result says what changed hands: the task the branch belonged to is closed with the repair, the branch retired" '["T-3"] ["L-1"] T-1' "$(print -r -- "$OUT" | jq -r '"\(.handed.closed_with_it|tojson) \(.handed.retired_branches|tojson) \(.handed.to)"')"
check "…the waived task's check is listed as waived, not lost" '[{"ac":"AC-4","cmd":"test -f wire.py","from":"T-5","by":"T-5"}]' "$(rt impl_status "{\"run_id\":\"$H2\"}" | jq -c .waived_checks)"
rt route_wave "{\"run_id\":\"$H2\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
hlane $H2 T-4 L-2 h2b
HM=$(rt assign_wave_merge "{\"run_id\":\"$H2\"}")
check "the next merge defers the AC's check before it runs anything" '[{"ac":"AC-3","cmd":"test -f cli.py","waiting_on":["T-1"]}] []' "$(print -r -- "$HM" | jq -c .deferred_merge_checks) $(jq -c '.checks.merge' $(print -r -- "$HM" | jq -r .manifest_file))"
checknot "…and does not take the retired branch" "$H2B" "$(jq -c .lanes $(print -r -- "$HM" | jq -r .manifest_file))"
rt close_impl_run "{\"run_id\":\"$H2\",\"outcome\":\"aborted\"}" >/dev/null

# AB-r1 3: a hand-over may not leave a task waiting on itself. A cycle through other tasks is refused; a direct
# dependency of the replacement on the task it replaces is dropped (it stands for that work now)
H3=$(depmk $T/h3 handthree)
check "superseded_by a task that waits on this one through another task is refused, naming the cycle" "T-1 cannot be superseded_by T-5: T-2 depends on T-1 and T-5 waits on T-2, so handing T-1's dependents to T-5 would leave T-5 waiting on itself (T-5 -> T-2 -> T-5) — close T-2 in favour of T-5 first, or name a task that does not depend on T-1" "$(rsx $H3 T-1 superseded_by T-5)"
check "…and nothing changed" 'pending ["T-1"] 0' "$(RTJ $T/h3 '"\(.tasks[0].status) \(.tasks[1].depends_on|tojson) \(.seq)"')"
OUT=$(rsx $H3 T-1 superseded_by T-2)
check "superseded_by a task that depends on this one directly: accepted, and that dependency is dropped" '["T-1"]' "$(print -r -- "$OUT" | jq -c .handed.dropped_dependencies)"
check "…the replacement waits on nothing and holds the closed task's acceptance check next to its own" '[] [{"ac":"AC-2","cmd":"test -f src/b.py"},{"ac":"AC-1","cmd":"test -f src/a.py","from":"T-1"}]' "$(RTJ $T/h3 '.tasks[]|select(.id=="T-2")|"\(.depends_on|tojson) \(.local_checks|tojson)"')"
rt close_impl_run "{\"run_id\":\"$H3\",\"outcome\":\"aborted\"}" >/dev/null

# AB-r1 4 (and 3, the proposal case): one owner per finding, and the finding's check moves with it
H4=$(newrun $T/h4 handfour)
rt route_wave "{\"run_id\":\"$H4\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
hlane $H4 T-4 L-1 h4a
HM=$(rt assign_wave_merge "{\"run_id\":\"$H4\"}")
jq -n '{wave:1,base_sha:"b",head_sha:"hh41",merged:[],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$HM" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$H4\"}" >/dev/null
GH4=$(rt open_wave_gate "{\"run_id\":\"$H4\"}" | jq -r .gate_run_id); gate_cycle $GH4 1
for d in "docs name the wrong function" "docs miss mul"; do
  rt ledger_add "$(jq -nc --arg r $GH4 --arg d "$d" '{run_id:$r,severity:"MAJOR",description:$d,ref:"docs.md:1",fix:"fix it",lane:"codex"}')" >/dev/null
done
for f in F-001 F-002; do rt adjudicate "{\"run_id\":\"$GH4\",\"finding_id\":\"$f\",\"disposition\":\"ADOPTED\",\"evidence\":\"docs.md:1 shows it\"}" >/dev/null; done
rt record_wave_gate "{\"run_id\":\"$H4\",\"finding_checks\":{\"F-001\":\"test -f docs.md\"}}" >/dev/null
HG1=$(RTJ $T/h4 '.tasks[]|select(.finding_id=="F-001")|.id'); HG2=$(RTJ $T/h4 '.tasks[]|select(.finding_id=="F-002")|.id')
rsx $H4 $HG1 superseded_by T-2 >/dev/null
check "a finding task closed in favour of a plan task: that task owns the finding, with the finding's check" '["F-001"] [{"ac":"AC-2","cmd":"! grep -q TODO mul.py"},{"ac":"F-001","cmd":"test -f docs.md"}]' "$(RTJ $T/h4 '.tasks[]|select(.id=="T-2")|"\(.finding_ids|tojson) \(.local_checks|tojson)"')"
NT4=$(RTJ $T/h4 '.tasks|length')
OUT=$(rt route_wave "{\"run_id\":\"$H4\",\"candidates\":[{\"new\":{\"title\":\"again\",\"ac_refs\":[],\"rationale\":\"r\",\"covers_findings\":[\"F-001\"]}}]}")
check "a proposal covering a finding an open task took over is refused: no second owner, no duplicate work" "open task T-2 covers F-001 (it took F-001 over from $HG1) — it already answers for F-001: leave F-001 out, or resolve_task T-2 first" "$OUT"
OUT=$(rt route_wave "{\"run_id\":\"$H4\",\"candidates\":[{\"task_id\":\"T-2\"},{\"new\":{\"title\":\"fix two\",\"ac_refs\":[],\"rationale\":\"r2\",\"covers_findings\":[\"F-002\"],\"depends_on\":[\"$HG2\"]}}]}")
HP=$(RTJ $T/h4 '.tasks[-1].id')
check "a proposal that depends on the finding task it takes over does not wait on itself: it starts" "[\"T-2\",\"$HP\"]" "$(print -r -- "$OUT" | jq -c .picked)"
check "…its dependency on that task is dropped; it is the finding's one owner; the finding task is closed" "[] [\"F-002\"] skipped" "$(RTJ $T/h4 '.tasks[-1]|"\(.depends_on|tojson) \(.finding_ids|tojson)"') $(RTJ $T/h4 ".tasks[]|select(.id==\"$HG2\")|.status")"
hlane $H4 T-2 L-2 h4b; hlane $H4 $HP L-3 h4c
HM=$(rt assign_wave_merge "{\"run_id\":\"$H4\"}")
mres $(print -r -- "$HM" | jq -r .result_path) 2 hh42 "[{\"lane\":\"L-2\",\"branch\":\"$(RTJ $T/h4 '.lanes[1].branch')\",\"sha\":\"m2\"},{\"lane\":\"L-3\",\"branch\":\"$(RTJ $T/h4 '.lanes[2].branch')\",\"sha\":\"m3\"}]" '[]'
rt record_wave_merge "{\"run_id\":\"$H4\"}" >/dev/null
G=$(rt open_wave_gate "{\"run_id\":\"$H4\"}")
check "each finding is carried under its one owner (covered_by: the task it was taken over from)" "F-001 T-2 $HG1,F-002 $HP null" "$(print -r -- "$G" | jq -r '[.carried_findings[]|"\(.finding_id) \(.task_id) \(.covered_by)"]|join(",")')"
gate_cycle $GH4 2; rt record_wave_gate "{\"run_id\":\"$H4\"}" >/dev/null
rt route_wave "{\"run_id\":\"$H4\",\"candidates\":[{\"new\":{\"title\":\"redo one\",\"ac_refs\":[],\"rationale\":\"r3\",\"covers_findings\":[\"F-001\"]}}]}" >/dev/null
check "a proposal covering a finding whose owner is done takes it over, with its check" '["F-001"] [{"ac":"F-001","cmd":"test -f docs.md"}] false' "$(RTJ $T/h4 '.tasks[-1]|"\(.finding_ids|tojson) \(.local_checks|tojson) \(.attest_only)"')"
check "…the done task no longer owns the finding or its check" 'null [{"ac":"AC-2","cmd":"! grep -q TODO mul.py"}]' "$(RTJ $T/h4 '.tasks[]|select(.id=="T-2")|"\(.finding_ids) \(.local_checks|tojson)"')"
rt close_impl_run "{\"run_id\":\"$H4\",\"outcome\":\"aborted\"}" >/dev/null

print "== a tracker written by the 1.9.0 server (no layout, no test_paths, tasks without depends_on) resumes routing and keeps the shared output directories =="
RO=$(newrun $T/ro oldshape); ROR=$T/ro
jq 'del(.layout, .test_paths, .tasks[].depends_on)' $ROR/.spec-ralph/tracker.json > $T/ro.tmp && mv $T/ro.tmp $ROR/.spec-ralph/tracker.json
check "impl_status reads it: depends_on defaults to []" '[]' "$(rt impl_status "{\"run_id\":\"$RO\"}" | jq -c '.tasks[]|select(.id=="T-1")|.depends_on')"
rt route_wave "{\"run_id\":\"$RO\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
OA=$(rt assign_lane_iteration "{\"run_id\":\"$RO\",\"task_id\":\"T-4\"}")
check "its lanes stay at .spec-ralph/lanes" "$ROR/.spec-ralph/lanes/L-1/iter-1" "$(print -r -- "$OA" | jq -r .out_dir)"
iterfile $(print -r -- "$OA" | jq -r .out_dir) 1 0 o1 nochecks; rt record_lane_iteration "{\"run_id\":\"$RO\",\"lane_id\":\"L-1\"}" >/dev/null; doattest $RO L-1 T-4 FIXED >/dev/null
OM=$(rt assign_wave_merge "{\"run_id\":\"$RO\"}")
check "…its waves at .spec-ralph/waves" "$ROR/.spec-ralph/waves/w1/merge-manifest.json" "$(print -r -- "$OM" | jq -r .manifest_file)"
jq -n '{wave:1,base_sha:"b",head_sha:"ho1",merged:[],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$OM" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RO\"}" >/dev/null
GO=$(rt open_wave_gate "{\"run_id\":\"$RO\"}" | jq -r .gate_run_id); gate_cycle $GO 1
check "…and its gate at .spec-ralph/gate" "yes" "$([[ -f $ROR/.spec-ralph/gate/review-run/tracker.json ]] && echo yes || echo no)"
rt record_wave_gate "{\"run_id\":\"$RO\"}" >/dev/null
check "wave 2 of the old run routes by rules (no depends_on on any task: plan order and file overlap decide)" '["T-1","T-2"]' "$(rt route_wave "{\"run_id\":\"$RO\",\"candidates\":[{\"task_id\":\"T-2\"},{\"task_id\":\"T-1\"}]}" | jq -c .picked)"
rt close_impl_run "{\"run_id\":\"$RO\",\"outcome\":\"aborted\"}" >/dev/null

print "== a tracker written before the hand-over model (obligations still on closed tasks) is normalised on load and behaves the same =="
HL=$(depmk $T/hl legacy)
# the shape ad78b1a wrote: closed tasks keep their checks, ACs and findings, dependents still name them, resolutions are numbered by resolved_seq
jq 'del(.handover, .seq, .changes) | .resolved_seq=4 | .task_seq=7
  | (.tasks[]|select(.id=="T-1")) |= (.status="skipped" | .resolution={kind:"superseded_by",by_task:"T-3",reason:"r",at:"2026-11-09T09:00:00Z",seq:1})
  | (.tasks[]|select(.id=="T-3")) |= (.status="skipped" | .resolution={kind:"superseded_by",by_task:"T-4",reason:"r",at:"2026-11-09T09:01:00Z",seq:2})
  | (.tasks[]|select(.id=="T-6")) |= (.status="skipped" | .resolution={kind:"on_base",by_task:null,reason:"r",at:"2026-11-09T09:02:00Z",seq:3})
  | .tasks += [{id:"T-7",title:"Gate finding F-001: x",plan_step:null,step_text:"MAJOR finding F-001",attest_only:false,local_checks:[{ac:"F-001",cmd:"test -f docs.md"}],regression_check:{ac:"F-001",cmd:"test -f docs.md"},ac_refs:[],source:"gate-finding",finding_id:"F-001",status:"skipped",history:[],resolution:{kind:"superseded_by",by_task:"T-2",reason:"r",at:"2026-11-09T09:03:00Z",seq:4}}]' $T/hl/.spec-ralph/tracker.json > $T/hl.tmp && mv $T/hl.tmp $T/hl/.spec-ralph/tracker.json
STL=$(rt impl_status "{\"run_id\":\"$HL\"}")
check "the board of the old tracker: a chain of resolutions shows where it ends" '{"task_id":"T-4","status":"pending","state":"open"}' "$(print -r -- "$STL" | jq -c '.tasks[]|select(.id=="T-1")|.resolved_to')"
check "…the on_base task's check is the run's" '[{"ac":"AC-6","cmd":"test -f src/f.py","from":"T-6"}]' "$(print -r -- "$STL" | jq -c .run_checks)"
check "…the old resolution numbers are kept: no merge has run with any of the four" '4' "$(print -r -- "$STL" | jq '.unverified|length')"
check "…and a read writes nothing: the file is still in the old shape" 'null' "$(RTJ $T/hl '.handover')"
OUT=$(rt route_wave "{\"run_id\":\"$HL\",\"candidates\":[{\"task_id\":\"T-2\"}]}")
check "a dependent of a superseded task waits on the task at the end of the old chain, as before" 'not_ready: waits on T-4 (pending; T-1 was resolved to it)' "$(print -r -- "$OUT" | jq -r '.reasons["T-2"]')"
check "the first write stores the normalised state: closed tasks hold nothing" '1 [] [] null' "$(RTJ $T/hl '"\(.handover) \(.tasks[0].local_checks|tojson) \(.tasks[0].ac_refs|tojson) \(.tasks[]|select(.id=="T-7")|.finding_id)"')"
rt route_wave "{\"run_id\":\"$HL\",\"candidates\":[{\"task_id\":\"T-4\"}]}" >/dev/null
hlane $HL T-4 L-1 hla
HM=$(rt assign_wave_merge "{\"run_id\":\"$HL\"}")
check "once the task at the end is done, the merge runs the superseded tasks' check and the run's (the finding's check waits with its open owner)" '["T-1 test -f src/a.py","T-4 test -f src/d.py","T-6 test -f src/f.py"]' "$(jq -c '[.checks.local[]|"\(.task_id) \(.cmd)"]' $(print -r -- "$HM" | jq -r .manifest_file))"
mres $(print -r -- "$HM" | jq -r .result_path) 1 hl1 "[{\"lane\":\"L-1\",\"branch\":\"$(RTJ $T/hl '.lanes[0].branch')\",\"sha\":\"m1\"}]" '[]'
rt record_wave_merge "{\"run_id\":\"$HL\"}" >/dev/null
rt close_impl_run "{\"run_id\":\"$HL\",\"outcome\":\"aborted\"}" >/dev/null
# resolutions from before the numbering are judged against the merges by timestamp
HN=$(depmk $T/hn legacyn)
jq 'del(.handover, .seq, .changes) | .wave=1 | .cycle=1
  | .waves=[{n:1,base_sha:.base_sha,task_ids:[],route:{},lanes:[],merge_assigned:{assigned_at:"2026-11-09T10:00:00Z"},merge:{recorded_at:"2026-11-09T10:05:00Z",head_sha:.base_sha,merged:[],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true,deferred_merge_checks:[],new_tasks:[]},gate:{cycle:null,status:"OPEN",no_review:"x"},gate_scope:{scope:"none",why:"x"}}]
  | (.tasks[]|select(.id=="T-6")) |= (.status="skipped" | .resolution={kind:"on_base",by_task:null,reason:"r",at:"2026-11-09T09:00:00Z"})
  | (.tasks[]|select(.id=="T-1")) |= (.status="skipped" | .resolution={kind:"waived",by_task:null,reason:"r",at:"2026-11-09T11:00:00Z"})' $T/hn/.spec-ralph/tracker.json > $T/hn.tmp && mv $T/hn.tmp $T/hn/.spec-ralph/tracker.json
check "an unnumbered resolution made before a merge was assigned counts as verified, one made after it does not" '["T-1 was resolved waived"]' "$(rt impl_status "{\"run_id\":\"$HN\"}" | jq -c .unverified)"
rt close_impl_run "{\"run_id\":\"$HN\",\"outcome\":\"aborted\"}" >/dev/null

#### FOOTER
check "impl.mjs has no git push / gh pr / gh repo" "0" "$(grep -cE 'git push|gh pr|gh repo' $SERVER/impl.mjs || true)"
check "stderr clean" "0" "$(grep -vc '^$' $T/stderr.log 2>/dev/null || echo 0)"
print "\n$pass passed, $fail failed"; [[ $fail -eq 0 ]]
