#!/bin/zsh
# v1.11 contract test: workspace runs (several repos, one build). The plan's "## Repos", "Repo:" lines and [alias] tags;
# the workspace marker and repo discovery; create_impl_run with workspace (refusals, repo claims in state.json, per-repo
# integration branches); a two-wave build with the REAL lane-iter / wave-merge runners (lanes in their own repo, one
# merge per wave over every repo, checks in the repo they name, $SPEC_RALPH_WS for a cross-repo check), a conflict in
# one repo deferring the Verification command until the repair lands, the gate's composite snapshot and per-repo diff
# command, resolve_task across repos refused, and close releasing the repos. Single-repo runs are covered elsewhere.
# Usage: zsh test-workspace.sh      (wipes /tmp/rt-ws)
set -u
TD=${RT_TD:-${0:A:h}}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
SERVER=$TD/../server
T=$(cd /tmp && pwd -P)/rt-ws   # real path: the tracker records realpaths
rm -rf $T && mkdir -p $T/srv $T/state
cp $SERVER/review-tracker.mjs $SERVER/jev.mjs $SERVER/impl.mjs $SERVER/prompts.mjs $SERVER/jev-integrity.mjs $SERVER/test-paths.mjs $SERVER/gate-model.mjs $SERVER/workspace.mjs $SERVER/ports.mjs $SERVER/experiment.mjs $T/srv/ && ln -s $SERVER/node_modules $T/srv/node_modules
export REVIEW_TRACKER_JEV_FAKE=1 REVIEW_TRACKER_STATE_DIR=$T/state REVIEW_TRACKER_COMPANION_ROOT=$TD/../companions SPEC_RALPH_SERVER_ROOT=$TD/..
unset SPEC_RALPH_EXECUTOR_CMD
PATHENV="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

source $TD/rt-persist.zsh
rt_start $T/srv/review-tracker.mjs $T/stderr.log
trap rt_stop EXIT
pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:900}"; fi }
checknot() { if [[ "$3" != *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  must NOT contain: $2\n  got: ${3:0:900}"; fi }
mkrepo() { # mkrepo <dir>
  rm -rf $1 && mkdir -p $1 && git -C $1 init -q -b main && git -C $1 config user.email t@t && git -C $1 config user.name t
  print x > $1/README.md; git -C $1 add -A; git -C $1 commit -qm init
}
runcmd() { # runcmd <executor shell snippet> <assigned json> : run the real lane-iter / wave-merge command
  ( export SPEC_RALPH_EXECUTOR_CMD="$1"; eval "$(print -r -- "$2" | jq -r .command)" ); }
doattest() { # doattest <run> <lane> <task> <stance>
  local at; at=$(rt assign_lane_attest "{\"run_id\":\"$1\",\"lane_id\":\"$2\"}"); print "ATTEST $3: $4 — evidence" > $(print -r -- "$at" | jq -r .output_file)
  rt record_lane_attest "{\"run_id\":\"$1\",\"lane_id\":\"$2\"}"
}
gate_cycle() { # gate_cycle <gate run id> <cycle> : codex returns SHIP, the other lanes retire
  print '<!-- spec-workflow:skeleton v1 role=verify -->\nverify the merged head' > $T/gp.md
  rt assign_task "{\"run_id\":\"$1\",\"lane\":\"codex\",\"prompt_file\":\"$T/gp.md\",\"command\":\"true\",\"output_file\":\"$T/ship-$1-$2.md\"}" >/dev/null
  sleep 1.1; print 'VERDICT: SHIP' > $T/ship-$1-$2.md
  rt record_result "{\"run_id\":\"$1\",\"lane\":\"codex\",\"exit_code\":0}" >/dev/null
  rt abandon_lane "{\"run_id\":\"$1\",\"lane\":\"claude-blind\"}" >/dev/null
}
create() { # create <plan> <extra json> -> create_impl_run output (workspace W)
  rt create_impl_run "$(jq -nc --arg p $1 --arg w $W --arg pe "$PATHENV" --argjson x "${2:-{\}}" '{plan_path:$p,workspace:$w,path_env:$pe} + $x')"
}

# the workspace: three sibling repos under a directory that is not a repo, and its marker
W=$T/ws
mkdir -p $W/.claude/specs
for r in api web lib; do mkrepo $W/$r; done
mkdir -p $W/nested && mkrepo $W/nested/deep
print '{"id":"acme","repos":{"deep":"nested/deep"}}' > $W/.spec-workspace.json
SPECS=$W/.claude/specs

print "== 1. plan parsing: ## Repos, Repo:, [alias] tags, SR_REPO commands =="
cat > $SPECS/feat.plan.md <<'EOF'
# feat
> Status: APPROVED by user on 2026-11-10

## Repos
- `api` — the backend
- `web` — the frontend

## Steps
1. **Add the route.** Create `src/route.txt` with the route.
   Repo: api
   Depends on: none
2. **Call the route.** Create `src/call.txt` naming the route.
   Repo: web
   Depends on: step 1

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | `grep -q v1 src/route.txt` |
| AC-2 | 2 | `grep -q v1 src/call.txt` |
| AC-3 | 1, 2 | [web] `sh check-contract.sh` |

## Verification
- [api] `test -f README.md`

## Protected paths
- [api] `golden/**`
EOF
# the cross-repo contract check: web's call names the route api serves, read through the merged workspace
print 'grep -q "$(cat "$SPEC_RALPH_WS/api/src/route.txt")" src/call.txt' > $W/web/check-contract.sh
git -C $W/web add -A && git -C $W/web commit -qm contract
PV=$("$NODE" $TD/../../skills/spec-flow/scripts/preview_plan.mjs $SPECS/feat.plan.md)
check "preview finds the workspace above the plan" "\"workspace\": \"$W\"" "$PV"
check "…binds each task to its repo" '"repo": "web"' "$PV"
check "…the local check of an api step runs in api" 'AC-1: SR_REPO=api grep -q v1 src/route.txt' "$PV"
check "…the tagged cross-repo AC is a merge check in web" 'AC-3: SR_REPO=web sh check-contract.sh' "$PV"
check "…the tagged Verification command runs in api" 'SR_REPO=api test -f README.md' "$PV"
check "…a tagged protected glob belongs to its repo" 'api:golden/**' "$PV"
check "…no problems" '"problems": []' "$PV"

print "== 2. create_impl_run refusals (nothing is created or claimed) =="
check "repo and workspace together are refused" 'exactly one of repo' "$(rt create_impl_run "$(jq -nc --arg p $SPECS/feat.plan.md --arg w $W --arg pe "$PATHENV" '{plan_path:$p,workspace:$w,repo:$w,path_env:$pe}')")"
check "a multi-repo plan with repo= is refused" 'run it with a workspace' "$(rt create_impl_run "$(jq -nc --arg p $SPECS/feat.plan.md --arg r $W/api --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')")"
check "light is refused for a workspace run" 'light path does not take a multi-repo plan' "$(create $SPECS/feat.plan.md '{"light":true}')"
check "a directory without the marker is not a workspace" 'is not a workspace root' "$(rt create_impl_run "$(jq -nc --arg p $SPECS/feat.plan.md --arg w $W/api --arg pe "$PATHENV" '{plan_path:$p,workspace:$w,path_env:$pe}')")"
sed 's/- `web` — the frontend/- `nope` — missing/' $SPECS/feat.plan.md > $SPECS/unknown.plan.md
check "an alias the workspace does not have is refused, naming the repos it has" 'repos: api, deep, lib, web' "$(create $SPECS/unknown.plan.md)"
sed 's/^## Repos$/## Notes/' $SPECS/feat.plan.md > $SPECS/norepos.plan.md
check "a plan without ## Repos is refused with workspace" 'has no "## Repos" section' "$(create $SPECS/norepos.plan.md)"
sed 's/^   Repo: web$//' $SPECS/feat.plan.md > $SPECS/norepo-step.plan.md
check "a step without a Repo: line is refused" 'step 2: no "Repo: <alias>" line' "$(create $SPECS/norepo-step.plan.md)"
print dirt >> $W/web/README.md
check "a dirty repo is refused, naming it" "repo web ($W/web): working tree is dirty" "$(create $SPECS/feat.plan.md)"
git -C $W/web checkout -q README.md
check "the refusals claimed nothing" "{}" "$(jq -c '.claims // {}' $W/.spec-ralph/state.json 2>/dev/null || print '{}')"
check "…and created no run directory" "no" "$([[ -d $W/.spec-ralph/runs ]] && ls $W/.spec-ralph/runs | grep -q . && echo yes || echo no)"

print "== 3. create: per-repo state, claims, a second run on a held repo refused =="
OUT=$(create $SPECS/feat.plan.md)
RID=$(print -r -- "$OUT" | jq -r .run_id); R8=${RID:2:8}
TR=$W/.spec-ralph/runs/$R8/tracker.json
TJ() { jq -r "$1" $TR; }
check "created over two repos" '"api"' "$(print -r -- "$OUT" | jq -c '.repos|keys')"
check "the tracker lives in the workspace, per run" "layout 3" "layout $(TJ .layout)"
check "each repo has its own integration branch, created in that repo" "spec-ralph/feat-$R8/integration" "$(git -C $W/api branch --list "spec-ralph/feat-$R8/integration") $(git -C $W/web branch --list "spec-ralph/feat-$R8/integration")"
check "…and not in a repo the plan does not name" "" "$(git -C $W/lib branch --list 'spec-ralph/*')"
check "tasks carry their repo" "api web" "$(TJ '[.tasks[].repo]|join(" ")')"
check "state.json lists the open build with its repos" "open api,web" "$(jq -r ".builds[\"$RID\"] | \"\(.status) \(.repos|keys|join(\",\"))\"" $W/.spec-ralph/state.json)"
check "…and the claims" "$RID $RID" "$(jq -r '"\(.claims.api.run_id) \(.claims.web.run_id)"' $W/.spec-ralph/state.json)"
check "no exclude entry was written into a repo (state is outside them)" "no" "$(grep -q spec-ralph $W/api/.git/info/exclude && echo yes || echo no)"
OUT2=$(create $SPECS/feat.plan.md)
check "the same plan again resumes the open run" '"resumed": true' "$OUT2"
check "a workspace resume rejects a changed timeout" 'executor_timeout_sec cannot change on resume' "$(create $SPECS/feat.plan.md '{"executor_timeout_sec":3600}')"
check "a workspace resume rejects a different reviewer roster" 'gate_lanes cannot change on resume' "$(create $SPECS/feat.plan.md '{"gate_lanes":[{"lane":"codex","role":"verify"},{"lane":"muse","role":"discover"}]}')"
cat > $SPECS/other.plan.md <<'EOF'
# other
> Status: APPROVED by user on 2026-11-10

## Repos
- `api`
- `lib`

## Steps
1. **Lib.** Create `x.txt`.
   Repo: lib
2. **Api.** Create `y.txt`.
   Repo: api

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | `test -f x.txt` |
| AC-2 | 2 | `test -f y.txt` |
EOF
check "a second plan declaring a held repo is refused, naming the holder" "api by $RID (feat)" "$(create $SPECS/other.plan.md)"
check "…and a single-repo run on a held repo is refused too" "held by open workspace run $RID" "$(rt create_impl_run "$(jq -nc --arg p $SPECS/norepos.plan.md --arg r $W/api --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')")"
cat > $SPECS/libonly.plan.md <<'EOF'
# libonly
> Status: APPROVED by user on 2026-11-10

## Repos
- `lib`

## Steps
1. **Lib.** Create `x.txt`.
   Repo: lib

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | `test -f x.txt` |
EOF
OUT3=$(create $SPECS/libonly.plan.md)
check "a plan on a disjoint repo runs side by side" '"resumed": false' "$OUT3"
RID3=$(print -r -- "$OUT3" | jq -r .run_id)
rt close_impl_run "{\"run_id\":\"$RID3\",\"outcome\":\"aborted\"}" >/dev/null
check "closing it releases its repo" "null" "$(jq -r '.claims.lib' $W/.spec-ralph/state.json)"

print "== 4. wave 1: a lane in api with the real runners =="
check "a proposal without a repo is refused" 'new.repo must name the repo' "$(rt route_wave "{\"run_id\":\"$RID\",\"candidates\":[{\"new\":{\"title\":\"x\",\"ac_refs\":[],\"rationale\":\"y\"}}]}")"
OUT=$(rt route_wave "{\"run_id\":\"$RID\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"T-2\"}]}")
check "T-2 waits on T-1 across repos" '"picked": [' "$OUT"
check "…only T-1 is picked" 'not_ready' "$(print -r -- "$OUT" | jq -r '.reasons["T-2"]')"
check "the wave is routed from a head per repo" "$(git -C $W/api rev-parse main) $(git -C $W/web rev-parse main)" "$(print -r -- "$OUT" | jq -r '"\(.bases.api) \(.bases.web)"')"
A1=$(rt assign_lane_iteration "{\"run_id\":\"$RID\",\"task_id\":\"T-1\"}")
check "the lane's worktree is under the run's directory" "$W/.spec-ralph/runs/$R8/worktrees/L-1" "$(print -r -- "$A1" | jq -r .worktree)"
check "…and its command targets the api repo" "--repo $W/api" "$(print -r -- "$A1" | jq -r .command | tr -d "'")"
runcmd 'mkdir -p src && echo v1 > src/route.txt' "$A1"
check "the lane branch lives in api" "yes" "$(git -C $W/api rev-parse -q --verify "spec-ralph/feat-$R8/T-1-l1" >/dev/null && echo yes || echo no)"
OUT=$(rt record_lane_iteration "{\"run_id\":\"$RID\",\"lane_id\":\"L-1\",\"jev\":false,\"jev_skip_reason\":\"test\"}")
check "its SR_REPO check ran in its worktree and passed" '"lane_status": "attesting"' "$OUT"
check "…the lane records its repo" "api" "$(TJ '.lanes[0].repo')"
doattest $RID L-1 T-1 FIXED >/dev/null
M1=$(rt assign_wave_merge "{\"run_id\":\"$RID\"}")
check "the merge manifest lists every repo of the run" "api,web" "$(jq -r '[.repos[].alias]|join(",")' $(print -r -- "$M1" | jq -r .manifest_file))"
check "…the merge worktree is the workspace mirror" "$W/.spec-ralph/runs/$R8/worktrees/_merge" "$(print -r -- "$M1" | jq -r .merge_worktree)"
runcmd true "$M1"
OUT=$(rt record_wave_merge "{\"run_id\":\"$RID\"}")
check "wave 1 merge: all checks pass (AC-3 waits on T-2)" '"all_checks_passed": true' "$OUT"
check "…AC-3 is deferred on T-2" 'AC-3' "$(print -r -- "$OUT" | jq -c .deferred_merge_checks)"
check "…one head per repo, api moved" "$(git -C $W/api rev-parse spec-ralph/feat-$R8/integration)" "$(print -r -- "$OUT" | jq -r .heads.api)"
check "…the snapshot names both repos" "api@" "$(print -r -- "$OUT" | jq -r .head_sha)"
check "the merged workspace mirrors the repos" "v1" "$(cat $W/.spec-ralph/runs/$R8/worktrees/_merge/api/src/route.txt)"
G1=$(rt open_wave_gate "{\"run_id\":\"$RID\"}")
check "the gate lanes start in the merged workspace" "$W/.spec-ralph/runs/$R8/worktrees/_merge" "$(print -r -- "$G1" | jq -r .merge_worktree)"
check "…with one git diff per repo" "git -C 'api' diff" "$(print -r -- "$G1" | jq -r .diff_cmd)"
check "…and the workspace skeleton" "merged workspace" "$(print -r -- "$G1" | jq -r '.gate_lanes[0].prompt_skeleton')"
check "…the gate snapshot is the composite of the heads" "+web@" "$(print -r -- "$G1" | jq -r .snapshot)"
gate_cycle $(print -r -- "$G1" | jq -r .gate_run_id) 1
rt record_wave_gate "{\"run_id\":\"$RID\"}" >/dev/null
check "state.json has api's new integration head" "$(git -C $W/api rev-parse spec-ralph/feat-$R8/integration)" "$(jq -r ".builds[\"$RID\"].repos.api.head" $W/.spec-ralph/state.json)"

print "== 5. wave 2: a lane in web; the cross-repo check runs at the merge =="
rt route_wave "{\"run_id\":\"$RID\",\"candidates\":[{\"task_id\":\"T-2\"}]}" >/dev/null
A2=$(rt assign_lane_iteration "{\"run_id\":\"$RID\",\"task_id\":\"T-2\"}")
check "the web lane's command targets web" "--repo $W/web" "$(print -r -- "$A2" | jq -r .command | tr -d "'")"
check "…and passes the merged workspace for \$SPEC_RALPH_WS" "--workspace-root $W/.spec-ralph/runs/$R8/worktrees/_merge" "$(print -r -- "$A2" | jq -r .command | tr -d "'")"
runcmd "mkdir -p src && echo 'calls v1' > src/call.txt && env > $T/l2-env.txt" "$A2"
check "the lane's executor sees SPEC_RALPH_WS (the merged workspace)" "SPEC_RALPH_WS=$W/.spec-ralph/runs/$R8/worktrees/_merge" "$(grep SPEC_RALPH_WS $T/l2-env.txt)"
rt record_lane_iteration "{\"run_id\":\"$RID\",\"lane_id\":\"L-2\",\"jev\":false,\"jev_skip_reason\":\"test\"}" >/dev/null
doattest $RID L-2 T-2 FIXED >/dev/null
M2=$(rt assign_wave_merge "{\"run_id\":\"$RID\"}"); runcmd true "$M2"
OUT=$(rt record_wave_merge "{\"run_id\":\"$RID\"}")
check "the cross-repo contract check ran in web against api's merged head and passed" '"all_checks_passed": true' "$OUT"
check "…it ran as AC-3" '"ac":"AC-3","cmd":"SR_REPO=web sh check-contract.sh","exit":0' "$(TJ '.waves[1].merge.merge_checks|tojson')"
G2=$(rt open_wave_gate "{\"run_id\":\"$RID\"}"); gate_cycle $(print -r -- "$G2" | jq -r .gate_run_id) 2
rt record_wave_gate "{\"run_id\":\"$RID\"}" >/dev/null
check "complete is offered" 'close_impl_run' "$(rt impl_status "{\"run_id\":\"$RID\"}" | jq -r '.next|join(" ")')"
OUT=$(rt close_impl_run "{\"run_id\":\"$RID\",\"outcome\":\"complete\"}")
check "the run completes with one integration branch per repo" "spec-ralph/feat-$R8/integration" "$(print -r -- "$OUT" | jq -r .repos.web.integration_branch)"
check "…the report lists both repos" "| web |" "$(cat $(print -r -- "$OUT" | jq -r .report))"
check "…state.json marks it closed and releases the repos" "closed complete null" "$(jq -r ".builds[\"$RID\"] | \"\(.status) \(.outcome)\"" $W/.spec-ralph/state.json) $(jq -r '.claims.api' $W/.spec-ralph/state.json)"
check "nothing was merged into main" "$(git -C $W/web rev-parse HEAD)" "$(git -C $W/web rev-parse main)"

print "== 6. a conflict in one repo defers the Verification command; resolve_task across repos refused =="
for r in api web; do git -C $W/$r checkout -q main; done
cat > $SPECS/clash.plan.md <<'EOF'
# clash
> Status: APPROVED by user on 2026-11-10

## Repos
- `api`
- `web`

## Steps
1. **Api one.** Edit `shared.txt`.
   Repo: api
2. **Api two.** Edit `other/shared.txt`.
   Repo: api
3. **Web.** Create `w.txt`.
   Repo: web

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | `test -f shared.txt` |
| AC-2 | 2 | `test -f shared.txt` |
| AC-3 | 3 | `test -f w.txt` |

## Verification
- [web] `sh verify.sh`
EOF
# web's Verification passes only once api's shared.txt says "two" (it reads api through the merged workspace)
print 'grep -q two "$SPEC_RALPH_WS/api/shared.txt"' > $W/web/verify.sh; git -C $W/web add -A; git -C $W/web commit -qm verify
OUT=$(create $SPECS/clash.plan.md); RC=$(print -r -- "$OUT" | jq -r .run_id); RC8=${RC:2:8}
TC() { jq -r "$1" $W/.spec-ralph/runs/$RC8/tracker.json; }
rt route_wave "{\"run_id\":\"$RC\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"T-2\"},{\"task_id\":\"T-3\"}]}" >/dev/null
for tk in T-1:one T-2:two; do
  A=$(rt assign_lane_iteration "{\"run_id\":\"$RC\",\"task_id\":\"${tk%%:*}\"}"); runcmd "echo ${tk##*:} > shared.txt" "$A"
done
A=$(rt assign_lane_iteration "{\"run_id\":\"$RC\",\"task_id\":\"T-3\"}"); runcmd 'echo w > w.txt' "$A"
for l in L-1:T-1 L-2:T-2 L-3:T-3; do
  rt record_lane_iteration "{\"run_id\":\"$RC\",\"lane_id\":\"${l%%:*}\",\"jev\":false,\"jev_skip_reason\":\"test\"}" >/dev/null; doattest $RC ${l%%:*} ${l##*:} FIXED >/dev/null
done
M=$(rt assign_wave_merge "{\"run_id\":\"$RC\"}"); runcmd true "$M"
OUT=$(rt record_wave_merge "{\"run_id\":\"$RC\"}")
check "api's second lane conflicts" '"repo": "api"' "$(print -r -- "$OUT" | jq '.conflicts[0]')"
check "…the repair task is bound to api" "api" "$(TC '[.tasks[]|select(.source=="merge-conflict")][0].repo')"
check "web's Verification (needs api's other lane) is deferred, not a fix task" "0" "$(TC '[.tasks[]|select(.source=="verification")]|length')"
check "…it waits on the repair" "$(TC '[.tasks[]|select(.source=="merge-conflict")][0].id')" "$(print -r -- "$OUT" | jq -c '.deferred_merge_checks')"
check "a resolve_task across repos is refused" 'hands work over only within one repo' "$(rt resolve_task "{\"run_id\":\"$RC\",\"task_id\":\"$(TC '[.tasks[]|select(.source=="merge-conflict")][0].id')\",\"resolution\":\"superseded_by\",\"by_task\":\"T-3\",\"reason\":\"x\"}")"
rt close_impl_run "{\"run_id\":\"$RC\",\"outcome\":\"aborted\"}" >/dev/null

print "== 7. a plan review indexed in the workspace (create_run / close_run workspace) =="
RV=$W/.spec-ralph/reviews/feat
check "a review run outside the workspace is refused" 'is not inside workspace' "$(rt create_run "$(jq -nc --arg w $W --arg b $T/elsewhere '{name:"feat-plan",lanes:["codex","grok"],base_dir:$b,workspace:$w}')")"
OUT=$(rt create_run "$(jq -nc --arg w $W --arg b $RV '{name:"feat-plan",lanes:["codex","grok"],base_dir:$b,workspace:$w}')")
RR=$(print -r -- "$OUT" | jq -r .run_id)
check "the review run lives under the workspace" "$RV/review-run/tracker.json" "$(print -r -- "$OUT" | jq -r .tracker_file)"
check "state.json lists it open" "open feat-plan" "$(jq -r ".reviews[\"$RR\"] | \"\(.status) \(.name)\"" $W/.spec-ralph/state.json)"
rt close_run "{\"run_id\":\"$RR\",\"reason\":\"test\",\"force\":true}" >/dev/null
check "close_run marks it closed there" "closed" "$(jq -r ".reviews[\"$RR\"].status" $W/.spec-ralph/state.json)"
check "the server reports 1.14.0" '"1.14.0"' "$(rt list_runs '{}' | jq .server_version)"

print "== 8. a failing Verification command is traced to the repo whose change brought it =="
cat > $SPECS/attr.plan.md <<'EOF'
# attr
> Status: APPROVED by user on 2026-11-10

## Repos
- `api`
- `web`
- `lib`

## Steps
1. **Api.** Create `a.txt`.
   Repo: api
2. **Web.** Create `b.txt`.
   Repo: web
3. **Lib.** Create `c.txt`.
   Repo: lib

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | `test -f a.txt` |
| AC-2 | 2 | `test -f b.txt` |
| AC-3 | 3 | `test -f c.txt` |

## Verification
- [web] `sh attr-one.sh`
- [lib] `sh attr-either.sh`
EOF
# web's command breaks on api's change alone; lib's breaks on api's change or on web's, each by itself
print 'test ! -f "$SPEC_RALPH_WS/api/break.txt" || { echo "FAIL contract with api"; exit 1; }' > $W/web/attr-one.sh
print 'test ! -f "$SPEC_RALPH_WS/api/break.txt" && test ! -f "$SPEC_RALPH_WS/web/b.txt" || { echo "FAIL lib sees a change"; exit 1; }' > $W/lib/attr-either.sh
for r in web lib; do git -C $W/$r add -A; git -C $W/$r commit -qm attr; done
OUT=$(create $SPECS/attr.plan.md); RA=$(print -r -- "$OUT" | jq -r .run_id); RA8=${RA:2:8}
check "the attribution run is created" '"resumed": false' "$OUT"
TA() { jq -r "$1" $W/.spec-ralph/runs/$RA8/tracker.json; }
rt route_wave "{\"run_id\":\"$RA\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"T-2\"},{\"task_id\":\"T-3\"}]}" >/dev/null
PORTS=()
for tk in "T-1:echo a > a.txt; echo x > break.txt" "T-2:echo b > b.txt" "T-3:echo c > c.txt"; do
  A=$(rt assign_lane_iteration "{\"run_id\":\"$RA\",\"task_id\":\"${tk%%:*}\"}"); PORTS+=($(print -r -- "$A" | jq -r .port)); runcmd "${tk#*:}" "$A"
done
check "the three lanes of one run have three ports" "3" "$(print -l $PORTS | sort -u | grep -c .)"

print "== 9. lane ports are reserved across runs (the registry in the state dir) =="
W2=$T/ws2; mkdir -p $W2/.claude/specs; mkrepo $W2/zed; print '{"id":"other"}' > $W2/.spec-workspace.json
cat > $W2/.claude/specs/zed.plan.md <<'EOF'
# zed
> Status: APPROVED by user on 2026-11-10

## Repos
- `zed`

## Steps
1. **Zed.** Create `z.txt`.
   Repo: zed

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | `test -f z.txt` |
EOF
zcreate() { rt create_impl_run "$(jq -nc --arg p $W2/.claude/specs/zed.plan.md --arg w $W2 --arg pe "$PATHENV" '{plan_path:$p,workspace:$w,path_env:$pe}')"; }
RZ=$(zcreate | jq -r .run_id)
rt route_wave "{\"run_id\":\"$RZ\",\"candidates\":[{\"task_id\":\"T-1\"}]}" >/dev/null
AZ=$(rt assign_lane_iteration "{\"run_id\":\"$RZ\",\"task_id\":\"T-1\"}"); PZ=$(print -r -- "$AZ" | jq -r .port)
check "a second open run's first lane is L-1 too" "L-1" "$(print -r -- "$AZ" | jq -r .lane_id)"
check "…and gets a port no lane of the other open run holds" "free" "$( (( ${PORTS[(Ie)$PZ]} )) && echo taken || echo free)"
check "the registry names the run and lane holding each port" "$RZ L-1" "$(jq -r ".ports[\"$PZ\"] | \"\(.run_id) \(.lane_id)\"" $T/state/ports.json)"
rt close_impl_run "{\"run_id\":\"$RZ\",\"outcome\":\"aborted\"}" >/dev/null
RZ2=$(zcreate | jq -r .run_id)
rt route_wave "{\"run_id\":\"$RZ2\",\"candidates\":[{\"task_id\":\"T-1\"}]}" >/dev/null
check "a closed run's port is handed out again" "$PZ" "$(rt assign_lane_iteration "{\"run_id\":\"$RZ2\",\"task_id\":\"T-1\"}" | jq -r .port)"
rt close_impl_run "{\"run_id\":\"$RZ2\",\"outcome\":\"aborted\"}" >/dev/null
# six reservations at once, each for a lane of its own open run: the lock makes them six different ports
mkdir -p $T/pstate; PIDS=()
for i in 1 2 3 4 5 6; do
  print "{\"status\":\"open\",\"lanes\":[{\"id\":\"L-1\",\"status\":\"running\"}]}" > $T/pstate/t$i.json
  ( cd $T/srv && "$NODE" --input-type=module -e "import {reservePort} from './ports.mjs'; console.log(reservePort('$T/pstate',{run_id:'r$i',lane_id:'L-1',tracker:'$T/pstate/t$i.json'}))" > $T/pstate/p$i.txt ) &
  PIDS+=($!)
done
wait $PIDS   # not a bare wait: the tracker server is a background job of this shell too
check "six concurrent reservations get six ports" "6" "$(cat $T/pstate/p*.txt | sort -u | grep -c .)"
print '{"status":"closed","lanes":[]}' > $T/pstate/t1.json
check "a port whose run closed goes to the next lane that asks" "$(cat $T/pstate/p1.txt)" "$(cd $T/srv && "$NODE" --input-type=module -e "import {reservePort} from './ports.mjs'; console.log(reservePort('$T/pstate',{run_id:'r7',lane_id:'L-1',tracker:'$T/pstate/t2.json'}))")"

print "== 8 (continued). the merge: bisect over the changed repos =="
for l in L-1:T-1 L-2:T-2 L-3:T-3; do
  rt record_lane_iteration "{\"run_id\":\"$RA\",\"lane_id\":\"${l%%:*}\",\"jev\":false,\"jev_skip_reason\":\"test\"}" >/dev/null; doattest $RA ${l%%:*} ${l##*:} FIXED >/dev/null
done
M=$(rt assign_wave_merge "{\"run_id\":\"$RA\"}"); runcmd true "$M"
OUT=$(rt record_wave_merge "{\"run_id\":\"$RA\"}")
WD=$W/.spec-ralph/runs/$RA8/waves/w1
check "both Verification commands fail on the merged heads" "2" "$(print -r -- "$OUT" | jq '[.failing[]|select(.kind=="verification")]|length')"
check "the baseline records each repo's base sha" "$(git -C $W/api rev-parse main) $(git -C $W/web rev-parse main)" "$(TA '.verification_baseline | "\(.repos.api) \(.repos.web)"')"
check "…and a composite sha, not null" "api@" "$(TA '.verification_baseline.sha')"
check "web's failure is traced to api's change by bisect" '{"changed":["api","web","lib"],"introduced_by":["api"],"method":"bisect"}' "$(TA '.waves[0].merge.verification[0].attribution|tojson')"
check "…the row names the repo the command ran in" "web" "$(TA '.waves[0].merge.verification[0].repo')"
check "…one rerun per changed repo" "3" "$(ls $WD/attr-1-*.log | wc -l | tr -d ' ')"
check "the fix task stays bound to the repo the command runs in" "web" "$(TA '[.tasks[]|select(.source=="verification")][0].repo')"
check "…carries the attribution" '["api"]' "$(TA '[.tasks[]|select(.source=="verification")][0].attribution.introduced_by|tojson')"
check "…and says so in its text" "Introduced by the change in repo api" "$(TA '[.tasks[]|select(.source=="verification")][0].step_text')"
check "a failure either change brings alone is inconclusive" 'inconclusive []' "$(TA '.waves[0].merge.verification[1].attribution | "\(.method) \(.introduced_by|tojson)"')"
check "…and its task says it was not traced" "Not traced to one repo" "$(TA '[.tasks[]|select(.source=="verification")][1].step_text')"
check "the merge worktrees are back on the merged heads" "$(TA '.integration_heads.api') $(TA '.integration_heads.web')" "$(git -C $W/.spec-ralph/runs/$RA8/worktrees/_merge/api rev-parse HEAD) $(git -C $W/.spec-ralph/runs/$RA8/worktrees/_merge/web rev-parse HEAD)"
check "…on the integration branch, not detached" "spec-ralph/attr-$RA8/integration" "$(git -C $W/.spec-ralph/runs/$RA8/worktrees/_merge/api symbolic-ref --short HEAD)"
rt close_impl_run "{\"run_id\":\"$RA\",\"outcome\":\"aborted\"}" >/dev/null
check "the report lists the traced failures" "| introduced by |" "$(cat $W/.spec-ralph/runs/$RA8/report.md)"
# one changed repo: no rerun, the answer is that repo
cat > $SPECS/attr1.plan.md <<'EOF'
# attr1
> Status: APPROVED by user on 2026-11-10

## Repos
- `api`
- `web`

## Steps
1. **Api.** Create `a.txt`.
   Repo: api

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | `test -f a.txt` |

## Verification
- [web] `sh attr-one.sh`
EOF
OUT=$(create $SPECS/attr1.plan.md); R1=$(print -r -- "$OUT" | jq -r .run_id); R18=${R1:2:8}
rt route_wave "{\"run_id\":\"$R1\",\"candidates\":[{\"task_id\":\"T-1\"}]}" >/dev/null
A=$(rt assign_lane_iteration "{\"run_id\":\"$R1\",\"task_id\":\"T-1\"}"); runcmd 'echo a > a.txt; echo x > break.txt' "$A"
rt record_lane_iteration "{\"run_id\":\"$R1\",\"lane_id\":\"L-1\",\"jev\":false,\"jev_skip_reason\":\"test\"}" >/dev/null; doattest $R1 L-1 T-1 FIXED >/dev/null
M=$(rt assign_wave_merge "{\"run_id\":\"$R1\"}"); runcmd true "$M"
rt record_wave_merge "{\"run_id\":\"$R1\"}" >/dev/null
check "one changed repo: single-change, naming it" 'single-change ["api"]' "$(jq -r '.waves[0].merge.verification[0].attribution | "\(.method) \(.introduced_by|tojson)"' $W/.spec-ralph/runs/$R18/tracker.json)"
check "…with no rerun" "0" "$(ls $W/.spec-ralph/runs/$R18/waves/w1 | grep -c '^attr-')"
rt close_impl_run "{\"run_id\":\"$R1\",\"outcome\":\"aborted\"}" >/dev/null

print "== 10. red-first on a workspace run: each red phase stays in its task's repo =="
cat > $SPECS/redws.plan.md <<'EOF'
# redws
> Status: APPROVED by user on 2026-11-10

## Repos
- `api`
- `web`

## Steps
1. **Feature.** Add the feature line to `calc.txt`; its test is `tests/test_feature.sh`.
   Repo: api
2. **Page.** Create `page.txt`.
   Repo: web

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | `sh tests/test_feature.sh` |
| AC-2 | 2 | `test -f page.txt` |
| AC-3 | 1, 2 | [web] `test -f page.txt` |

## Pins
- P-1.1 calc.txt carries the feature line
- AC-2: no test: docs — a text file
- P-3.1 the page and the feature ship together

## Test runner
- [api] `sh {files}`
- `sh {files}`
EOF
OUT=$(create $SPECS/redws.plan.md '{"red_first":true}'); RR=$(print -r -- "$OUT" | jq -r .run_id); RR8=${RR:2:8}
TRR=$W/.spec-ralph/runs/$RR8/tracker.json
TQ() { jq -r "$1" $TRR; }
redreview() { # redreview <lane> <pin> : the cross-vendor red review answers OK
  local at; at=$(rt assign_lane_attest "{\"run_id\":\"$RR\",\"lane_id\":\"$1\"}"); print "RED $2: OK — asserts it\nRED-VERDICT: OK" > $(print -r -- "$at" | jq -r .output_file)
  rt record_lane_attest "{\"run_id\":\"$RR\",\"lane_id\":\"$1\"}"
}
rec() { rt record_lane_iteration "{\"run_id\":\"$RR\",\"lane_id\":\"$1\",\"jev\":false,\"jev_skip_reason\":\"test\"}"; }
check "a workspace run is created with red_first" "true" "$(TQ .red_first)"
check "the cross-repo AC's pin gets no red phase, and create says so" "AC-3: its pins (P-3.1) get no red phase: steps 1, 2 deliver it" "$OUT"
check "a runner line without a repo tag is ignored with a warning" 'names no repo; tag the line [alias]' "$OUT"
check "the test runner is kept per repo, bound to it" '{"api":"SR_REPO=api sh {files}"}' "$(TQ '.test_runner|tojson')"
check "only the single-repo AC's pin sits on a task" 'T-1:P-1.1' "$(TQ '[.tasks[]|select(.pins)|"\(.id):\(.pins|map(.id)|join(","))"]|join(" ")')"
rt route_wave "{\"run_id\":\"$RR\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"T-2\"}]}" >/dev/null
A=$(rt assign_lane_iteration "{\"run_id\":\"$RR\",\"task_id\":\"T-1\"}")
check "the pinned api task starts red" "red" "$(print -r -- "$A" | jq -r .phase)"
check "…in the api repo" "--repo $W/api" "$(print -r -- "$A" | jq -r .command | tr -d "'")"
runcmd "mkdir -p tests && printf '# P-1.1 the feature line\ngrep -q feature calc.txt || { echo \"FAIL P-1.1: no feature line\"; exit 1; }\n' > tests/test_feature.sh" "$A"
check "a valid red iteration goes to its red review" '"lane_status": "attesting"' "$(rec L-1)"
check "the red review turns the lane green" 'green' "$(redreview L-1 P-1.1)"
REDSHA=$(TQ '.lanes[0].red.sha')
check "the red commit is in api, not in web" "yes no" "$(git -C $W/api cat-file -e $REDSHA 2>/dev/null && echo yes || echo no) $(git -C $W/web cat-file -e $REDSHA 2>/dev/null && echo yes || echo no)"
A=$(rt assign_lane_iteration "{\"run_id\":\"$RR\",\"task_id\":\"T-1\"}")
check "the green iteration holds the lane to the red commit" "--red-sha $REDSHA" "$(print -r -- "$A" | jq -r .command | tr -d "'")"
runcmd "printf '# P-1.1\nexit 0\n' > tests/test_feature.sh" "$A"
check "rewriting the frozen test fails the iteration" 'red-test-changed' "$(rec L-1)"
A=$(rt assign_lane_iteration "{\"run_id\":\"$RR\",\"task_id\":\"T-1\"}")
runcmd "git checkout -q $REDSHA -- tests/test_feature.sh; echo feature > calc.txt" "$A"
check "with the test restored and the feature written the lane passes" '"lane_status": "attesting"' "$(rec L-1)"
doattest $RR L-1 T-1 FIXED >/dev/null
A=$(rt assign_lane_iteration "{\"run_id\":\"$RR\",\"task_id\":\"T-2\"}")
check "the web task (no pin) has no red phase" "false" "$(print -r -- "$A" | jq -r 'has("phase")')"
runcmd 'echo page > page.txt' "$A"; rec L-2 >/dev/null; doattest $RR L-2 T-2 FIXED >/dev/null
M=$(rt assign_wave_merge "{\"run_id\":\"$RR\"}"); runcmd true "$M"
check "wave 1 merges both repos with every check passing" '"all_checks_passed": true' "$(rt record_wave_merge "{\"run_id\":\"$RR\"}")"
G=$(rt open_wave_gate "{\"run_id\":\"$RR\"}"); gate_cycle $(print -r -- "$G" | jq -r .gate_run_id) 1; rt record_wave_gate "{\"run_id\":\"$RR\"}" >/dev/null
# a gate-finding task in api: the finding id is its pin, api's runner over its red tests becomes its check
jq '.task_seq=3 | .tasks += [{id:"T-3",title:"Gate finding F-001: calc.txt has no unit",plan_step:null,step_text:"MAJOR finding F-001 at calc.txt: no unit",depends_on:[],ac_refs:[],local_checks:[],attest_only:true,status:"pending",source:"gate-finding",finding_id:"F-001",repo:"api",history:[]}]' $TRR > $TRR.tmp && mv $TRR.tmp $TRR
# …and one in web that claims api's pin: api's red evidence must not count for it
jq '.task_seq=4 | .tasks += [{id:"T-4",title:"web takes the pin",plan_step:null,step_text:"web side of the feature; test in tests/test_web.sh",depends_on:[],ac_refs:[],local_checks:[{ac:"AC-1",cmd:"SR_REPO=web sh tests/test_web.sh"}],attest_only:false,status:"pending",source:"proposed",repo:"web",pins:[{id:"P-1.1",ac:"AC-1",text:"the feature line"}],pin_from:{"P-1.1":"T-1"},history:[]}]' $TRR > $TRR.tmp && mv $TRR.tmp $TRR
rt route_wave "{\"run_id\":\"$RR\",\"candidates\":[{\"task_id\":\"T-3\"},{\"task_id\":\"T-4\"}]}" >/dev/null
A=$(rt assign_lane_iteration "{\"run_id\":\"$RR\",\"task_id\":\"T-3\"}"); LF=$(print -r -- "$A" | jq -r .lane_id)
check "a gate-finding task in api starts red with api's runner" "--test-runner SR_REPO=api sh {files}" "$(print -r -- "$A" | jq -r .command | tr -d "'")"
runcmd "printf '# F-001 the unit\ngrep -q unit calc.txt || { echo \"FAIL F-001: no unit\"; exit 1; }\n' > tests/test_f001.sh" "$A"
rec $LF >/dev/null
check "its runner check is bound to api" "SR_REPO=api sh tests/test_f001.sh" "$(TQ ".lanes[]|select(.id==\"$LF\")|.red.runner_check.cmd")"
redreview $LF F-001 >/dev/null
A=$(rt assign_lane_iteration "{\"run_id\":\"$RR\",\"task_id\":\"T-3\"}"); runcmd 'echo unit >> calc.txt' "$A"; rec $LF >/dev/null; doattest $RR $LF T-3 FIXED >/dev/null
A=$(rt assign_lane_iteration "{\"run_id\":\"$RR\",\"task_id\":\"T-4\"}"); LW=$(print -r -- "$A" | jq -r .lane_id)
check "api's reviewed red tests are no evidence for a web task: it starts red" "red" "$(print -r -- "$A" | jq -r .phase)"
runcmd "mkdir -p tests && printf '# P-1.1 web side\ngrep -q feature page.txt || { echo \"FAIL P-1.1: page lacks the feature\"; exit 1; }\n' > tests/test_web.sh" "$A"
rec $LW >/dev/null; redreview $LW P-1.1 >/dev/null
A=$(rt assign_lane_iteration "{\"run_id\":\"$RR\",\"task_id\":\"T-4\"}"); runcmd 'echo feature >> page.txt' "$A"; rec $LW >/dev/null; doattest $RR $LW T-4 FIXED >/dev/null
M=$(rt assign_wave_merge "{\"run_id\":\"$RR\"}"); runcmd true "$M"
OUT=$(rt record_wave_merge "{\"run_id\":\"$RR\"}")
check "wave 2: the red runner check ran at the merge, in api, and passed" '"all_checks_passed": true' "$OUT"
check "…it is in the manifest with its repo" "SR_REPO=api sh tests/test_f001.sh" "$(jq -c '.checks' "$(print -r -- "$M" | jq -r .manifest_file)")"
rt close_impl_run "{\"run_id\":\"$RR\",\"outcome\":\"aborted\"}" >/dev/null

print "\n$pass passed, $fail failed"
(( fail == 0 ))
