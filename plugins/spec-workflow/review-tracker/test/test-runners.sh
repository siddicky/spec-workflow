#!/bin/zsh
# Runner-level tests for spec-ralph's deterministic runners (bin/lane-iter.mjs, bin/wave-merge.mjs) on
# real git repos. The executor is a fake shaped like the companions: it runs $SCRIPT as a detached
# "writer" (own process group), records it in $SPEC_RALPH_CHILD_PIDFILE as "<pid> <pgid> <lstart>"
# and waits for it.
# Usage: zsh test-runners.sh      (wipes /tmp/rt-runners)
set -u
TD=${0:A:h}
SERVER=${TD:h}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
LI=$SERVER/bin/lane-iter.mjs
WM=$SERVER/bin/wave-merge.mjs
HOOKS=$SERVER/hooks/no-push
T=/tmp/rt-runners
R=$T/repo
rm -rf $T && mkdir -p $T/logs
unset SPEC_RALPH_EXECUTOR_CMD SPEC_RALPH_CHILD_PIDFILE GIT_DIR GIT_WORK_TREE GIT_CONFIG_COUNT
export RT=$T   # writer scripts and checks reach the scratch dir through this

pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print -r -- "PASS: $1"; else fail=$((fail+1)); print -r -- "FAIL: $1"; print -r -- "  want: $2"; print -r -- "  got: ${3:0:600}"; fi }
checkeq() { if [[ "$3" == "$2" ]]; then pass=$((pass+1)); print -r -- "PASS: $1"; else fail=$((fail+1)); print -r -- "FAIL: $1"; print -r -- "  want exactly: $2"; print -r -- "  got: ${3:0:600}"; fi }
J() { jq -r "$2" "$1" 2>&1 }
yn() { "$@" >/dev/null 2>&1 && print yes || print no }
waitfor() { # waitfor <seconds> <cmd...>: poll until the command succeeds
  local deadline=$((SECONDS + $1)); shift
  until "$@" >/dev/null 2>&1; do (( SECONDS < deadline )) || return 1; sleep 0.1; done
}
dead() { ! kill -0 $1 2>/dev/null }
lstart() { LC_ALL=C ps -o lstart= -p $1 | sed 's/^ *//; s/ *$//' }
reclive() { local pid pgid ls; read -r pid pgid ls < $1 && kill -0 $pid 2>/dev/null && [[ "$(lstart $pid)" == "$ls" ]] }
inode() { ls -di $1 | awk '{print $1}' }
mergehead() { yn git -C $1 rev-parse -q --verify MERGE_HEAD }
nostray() { ! pgrep -f 'rt-runners/(w-[a-z0-9]+\.sh|fake-exec\.mjs)|s5-slow|bin/(lane-iter|wave-merge)\.mjs .*rt-runners' }

cat > $T/fake-exec.mjs <<'EOF'
// Fake executor shaped like the companions: $SCRIPT runs as a detached writer (own process group),
// recorded in $SPEC_RALPH_CHILD_PIDFILE as "<pid> <pgid> <lstart>"; exits with the writer's status.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
const writer = spawn("/bin/sh", [process.env.SCRIPT], { detached: true, stdio: "inherit" });
const ps = spawnSync("ps", ["-o", "lstart=", "-p", String(writer.pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
fs.writeFileSync(process.env.SPEC_RALPH_CHILD_PIDFILE, `${writer.pid} ${writer.pid} ${ps.stdout.trim()}\n`);
writer.on("exit", (code) => process.exit(code ?? 1));
EOF
cat > $T/detach.mjs <<'EOF'
// detach.mjs <log> <cmd> [args...]: start cmd as the leader of a new process group, print its pid
import { spawn } from "node:child_process";
import fs from "node:fs";
const [log, cmd, ...args] = process.argv.slice(2);
const fd = fs.openSync(log, "w");
const child = spawn(cmd, args, { detached: true, stdio: ["ignore", fd, fd] });
console.log(child.pid);
child.unref();
EOF
cat > $T/argv-dump.mjs <<'EOF'
// stands in for a companion: records the argv lane-iter built for it
import fs from "node:fs";
fs.writeFileSync(process.env.ARGV_OUT, JSON.stringify(process.argv.slice(2)));
EOF
FAKE="'$NODE' '$T/fake-exec.mjs'"

# li <writer> <worktree> <branch> <base> <out-dir> <iter> <checks-file> [flags...]
li() {
  SCRIPT=$1 SPEC_RALPH_EXECUTOR_CMD=$FAKE "$NODE" $LI --repo $R --worktree $2 --branch $3 --base $4 \
    --prompt-file $T/prompt.md --checks-file $7 --out-dir $5 --iter $6 --path-env "$PATH" --hooks-dir $HOOKS \
    "${@:8}" 2>>$T/logs/runner.err
}
# wm <merge-worktree> <integration-branch> <manifest> <out-dir> [flags...]
wm() {
  "$NODE" $WM --repo $R --worktree $1 --branch $2 --manifest $3 --out-dir $4 --path-env "$PATH" "${@:5}" 2>>$T/logs/runner.err
}
lanes() { # lanes <id:task:branch>... -> manifest lanes JSON
  local l; for l in "$@"; do jq -nc --arg s "$l" '($s|split(":")) as $p | {id:$p[0],task_id:$p[1],branch:($p[2:]|join(":"))}'; done | jq -sc .
}

git init -q -b main $R
git -C $R config user.name rt && git -C $R config user.email rt@localhost && git -C $R config commit.gpgsign false
print 'x = 1' > $R/calc.py
git -C $R add -A && git -C $R commit -qm base
MAIN=$(git -C $R rev-parse main)
printf '# Task T-1\nAdd the feature.\n  keep "quotes", $dollars and --dashes\n' > $T/prompt.md
P=spec-ralph/demo-1234

print "== 1. two lanes off one base, clean wave merge =="
cat > $T/w-a.sh <<'EOF'
echo a > a.txt
env > "$RT/s1-env.txt"
EOF
echo 'echo b > b.txt' > $T/w-b.sh
print -r -- '[{"ac":"AC-1","cmd":"test -f a.txt"},{"ac":"AC-9","cmd":"! test -f b.txt"}]' > $T/c-a.json
print -r -- '[{"ac":"AC-2","cmd":"test -f b.txt && ! test -f a.txt"}]' > $T/c-b.json
BA=$P/T-1-l1; BB=$P/T-2-l2
li $T/w-a.sh $T/wt-a $BA main $T/out/a1 1 $T/c-a.json; rc=$?
RA=$T/out/a1/result.json
checkeq "lane A exits 0, committed, all_passed" "0 true true" "$rc $(J $RA '"\(.committed) \(.all_passed)"')"
checkeq "checks run in order; a leading ! inverts" "AC-1:0:false AC-9:0:false" "$(J $RA '[.checks[]|"\(.ac):\(.exit):\(.timed_out)"]|join(" ")')"
checkeq "check log is an absolute path in out-dir" "$T/out/a1/check-1.log" "$(J $RA '.checks[0].log')"
checkeq "base_sha = base, head_sha = new branch tip" "$MAIN $(git -C $R rev-parse $BA)" "$(J $RA '"\(.base_sha) \(.head_sha)"')"
checkeq "commit message + spec-ralph identity" "spec-ralph $BA iter 1|spec-ralph <spec-ralph@localhost>" "$(git -C $R log -1 --format='%s|%an <%ae>' $BA)"
checkeq "no setup ran, no QA dir" "[]|null" "$(J $RA '"\(.setup|tostring)|\(.qa_dir)"')"
for kv in "PATH=$PATH" PYTHONDONTWRITEBYTECODE=1 GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath "GIT_CONFIG_VALUE_0=$HOOKS" \
    "SPEC_RALPH_CHILD_PIDFILE=$T/out/a1/child.pid" "SPEC_RALPH_PROMPT_FILE=$T/prompt.md" SPEC_RALPH_ITER=1; do
  checkeq "executor env has ${kv%%=*}" yes "$(yn grep -qxF -- "$kv" $T/s1-env.txt)"
done
check "fake recorded its writer as pid pgid lstart" "yes" "$(yn grep -qE '^[0-9]+ [0-9]+ [A-Z][a-z]{2} ' $T/out/a1/child.pid)"
checkeq "lane.pid released" no "$(yn test -e $T/out/a1/lane.pid)"
li $T/w-b.sh $T/wt-b $BB main $T/out/b1 1 $T/c-b.json; rc=$?
checkeq "lane B exits 0, passes" "0 true" "$rc $(J $T/out/b1/result.json .all_passed)"

INT=$P/integration
git -C $R branch $INT main
jq -n --argjson l "$(lanes "L-1:T-1:$BA" "L-2:T-2:$BB")" '{wave:1,lanes:$l,checks:{
  verification:[{cmd:"test -f a.txt && test -f b.txt"}],
  merge:[{ac:"AC-3",cmd:"test -f b.txt"}],
  local:[{task_id:"T-1",ac:"AC-1",cmd:"test -f a.txt"},{task_id:"T-2",ac:"AC-2",cmd:"test -f b.txt"}]}}' > $T/m1.json
wm $T/wt-merge $INT $T/m1.json $T/out/w1; rc=$?
W1=$T/out/w1/result.json
checkeq "wave-merge exits 0" 0 $rc
checkeq "both lanes merged in manifest order; nothing else" "L-1 L-2|0|0|0" "$(J $W1 '"\([.merged[].lane]|join(" "))|\(.already|length)|\(.conflicts|length)|\(.errors|length)"')"
HI=$(git -C $R rev-parse $INT)
checkeq "base = integration start; head = last merge sha = branch tip" "$MAIN $HI $HI" "$(J $W1 '"\(.base_sha) \(.head_sha) \(.merged[-1].sha)"')"
checkeq "merged head contains both lanes' files" "a.txt b.txt calc.py" "$(git -C $R ls-tree -r --name-only $INT | tr '\n' ' ' | sed 's/ $//')"
checkeq "merge commits: --no-ff, message names lane and task" "spec-ralph wave 1: merge L-2 (T-2)|3" "$(git -C $R log -1 --format=%s $INT)|$(git -C $R rev-list --parents -n1 $INT | wc -w | tr -d ' ')"
checkeq "checks ran on the merged head" "0 0 0 0 true" "$(J $W1 '[.verification[0].exit,.merge_checks[0].exit,.local_checks[].exit,.all_checks_passed]|map(tostring)|join(" ")')"
checkeq "entries keep their fields" "T-2 AC-2 test -f b.txt" "$(J $W1 '.local_checks[1]|"\(.task_id) \(.ac) \(.cmd)"')"
checkeq "a cmd shared by two entries runs once (result + log copied)" "$T/out/w1/mcheck-1.log no" "$(J $W1 '.local_checks[1].log') $(yn test -e $T/out/w1/lcheck-2.log)"
checkeq "verification log name" "$T/out/w1/vcheck-1.log" "$(J $W1 '.verification[0].log')"
jq --argjson x "$(lanes "L-9:T-9:$P/nope")" '.lanes += $x | .checks.local += [{task_id:"T-9",ac:"AC-9",cmd:"test -f nope.txt"}]' $T/m1.json > $T/m1b.json
wm $T/wt-merge $INT $T/m1b.json $T/out/w1b; rc=$?
checkeq "re-run: merged lanes are 'already', a missing branch is an error, head unchanged" "0 L-1 L-2|0|L-9|$HI" "$rc $(J $T/out/w1b/result.json '"\([.already[].lane]|join(" "))|\(.merged|length)|\([.errors[].lane]|join(" "))|\(.head_sha)"')"
checkeq "a failing check fails the wave" "1 false" "$(J $T/out/w1b/result.json '"\(.local_checks[2].exit) \(.all_checks_passed)"')"

print "== 1b. a reused worktree is reset; executor and check timeouts =="
echo junk > $T/wt-b/junk.txt; echo dirty >> $T/wt-b/b.txt
cat > $T/w-hang.sh <<'EOF'
{ test -f junk.txt && echo junk; cat b.txt; } > "$RT/s1b-seen"
sleep 30
EOF
print -r -- '[{"ac":"AC-T","cmd":"sleep 20"}]' > $T/c-slow.json
li $T/w-hang.sh $T/wt-b $BB main $T/out/b2 2 $T/c-slow.json --executor-timeout-sec 1 --check-timeout-sec 1; rc=$?
R2=$T/out/b2/result.json
checkeq "exits 0 despite the timeouts" 0 $rc
checkeq "worktree was reset + cleaned before the executor ran" b "$(<$T/s1b-seen)"
checkeq "executor timeout -> exit 124, timed_out" "124 true" "$(J $R2 '"\(.executor_exit) \(.executor_timed_out)"')"
checkeq "check timeout -> exit 124, timed_out, not passed" "124 true false" "$(J $R2 '"\(.checks[0].exit) \(.checks[0].timed_out) \(.all_passed)"')"
checkeq "nothing written -> no commit, head = base" "false true" "$(J $R2 '"\(.committed) \(.head_sha == .base_sha)"')"
checkeq "the detached writer was stopped with its executor" no "$(yn reclive $T/out/b2/child.pid)"

print "== 2. forced conflict, then a conflict lane resolves it =="
echo "echo 'x = 2' > calc.py" > $T/w-c.sh
echo "echo 'x = 3' > calc.py" > $T/w-d.sh
print -r -- '[{"ac":"AC-1","cmd":"grep -q x calc.py"}]' > $T/c-calc.json
BC=$P/T-3-l3; BD=$P/T-4-l4
li $T/w-c.sh $T/wt-c $BC main $T/out/c1 1 $T/c-calc.json
li $T/w-d.sh $T/wt-d $BD main $T/out/d1 1 $T/c-calc.json
INT2=$P/int2; git -C $R branch $INT2 main
jq -n --argjson l "$(lanes "L-3:T-3:$BC" "L-4:T-4:$BD")" '{wave:2,lanes:$l,checks:{verification:[{cmd:"grep -qx \"x = 2\" calc.py"}]}}' > $T/m2.json
wm $T/wt-merge2 $INT2 $T/m2.json $T/out/w2; rc=$?
W2=$T/out/w2/result.json
checkeq "exits 0; first lane merged; exactly one conflict, on calc.py" "0 L-3|L-4:calc.py|1" "$rc $(J $W2 '"\([.merged[].lane]|join(" "))|\([.conflicts[]|"\(.lane):\(.files|join(","))"]|join(" "))|\(.conflicts|length)"')"
checkeq "merge worktree left clean: no MERGE_HEAD, empty status" "no|" "$(mergehead $T/wt-merge2)|$(git -C $T/wt-merge2 status --porcelain)"
checkeq "checks pass on the head without the conflicting lane" "true" "$(J $W2 .all_checks_passed)"
cat > $T/w-fix.sh <<'EOF'
if grep -q '^<<<<<<<' calc.py && grep -q '^>>>>>>>' calc.py; then echo 'x = 23' > calc.py; else echo 'no markers' > calc.py; fi
EOF
print -r -- '[{"ac":"AC-4","cmd":"grep -qx \"x = 23\" calc.py"},{"ac":"AC-5","cmd":"! grep -q \"<<<<<<<\" calc.py"}]' > $T/c-fix.json
BDF=$P/T-4-l4-fix
H2=$(git -C $R rev-parse $INT2)
li $T/w-fix.sh $T/wt-dfix $BDF $INT2 $T/out/dfix1 1 $T/c-fix.json --conflict-branch $BD; rc=$?
RF=$T/out/dfix1/result.json
checkeq "conflict lane: exit 0, committed, all_passed" "0 true true" "$rc $(J $RF '"\(.committed) \(.all_passed)"')"
checkeq "conflict lane starts from the integration head" "$H2" "$(J $RF .base_sha)"
checkeq "its commit has two parents: integration head + conflicting branch" "$H2 $(git -C $R rev-parse $BD)" "$(git -C $R rev-list --parents -n1 $(J $RF .head_sha) | cut -d' ' -f2-)"
jq --argjson l "$(lanes "L-3:T-3:$BC" "L-4:T-4:$BDF")" '.lanes = $l | .checks.verification = [{cmd:"grep -qx \"x = 23\" calc.py"}]' $T/m2.json > $T/m2b.json
wm $T/wt-merge2 $INT2 $T/m2b.json $T/out/w2b; rc=$?
checkeq "the resolution merges cleanly in the next wave" "0 L-3|L-4|0|true" "$rc $(J $T/out/w2b/result.json '"\([.already[].lane]|join(" "))|\([.merged[].lane]|join(" "))|\(.conflicts|length)|\(.all_checks_passed)"')"

print "== 3. python caches are never committed, so they cannot add/add conflict =="
for L in e f; do
  cat > $T/w-$L.sh <<EOF
mkdir -p __pycache__ pkg/__pycache__ .pytest_cache/v/cache
echo '$L = 1' > mod_$L.py
echo 'bytecode $L' > __pycache__/mod_$L.cpython-312.pyc
echo 'bytecode $L' > pkg/__pycache__/shared.cpython-312.pyc
echo '{"lane": "$L"}' > .pytest_cache/v/cache/lastfailed
echo 'cov $L' > .coverage
EOF
done
print -r -- '[{"ac":"AC-6","cmd":"ls mod_*.py"}]' > $T/c-py.json
BE=$P/T-5-l5; BF=$P/T-6-l6
li $T/w-e.sh $T/wt-e $BE main $T/out/e1 1 $T/c-py.json
li $T/w-f.sh $T/wt-f $BF main $T/out/f1 1 $T/c-py.json
checkeq "lane E committed its source only" "calc.py mod_e.py" "$(git -C $R ls-tree -r --name-only $BE | tr '\n' ' ' | sed 's/ $//')"
checkeq "lane F committed its source only" "calc.py mod_f.py" "$(git -C $R ls-tree -r --name-only $BF | tr '\n' ' ' | sed 's/ $//')"
checkeq "caches stay untracked in the worktree" yes "$(yn test -f $T/wt-e/__pycache__/mod_e.cpython-312.pyc)"
INT3=$P/int3; git -C $R branch $INT3 main
jq -n --argjson l "$(lanes "L-5:T-5:$BE" "L-6:T-6:$BF")" '{wave:3,lanes:$l,checks:{verification:[{cmd:"test -f mod_e.py && test -f mod_f.py"}]}}' > $T/m3.json
wm $T/wt-merge3 $INT3 $T/m3.json $T/out/w3; rc=$?
checkeq "both merge, no add/add conflict" "0 L-5 L-6|0|true" "$rc $(J $T/out/w3/result.json '"\([.merged[].lane]|join(" "))|\(.conflicts|length)|\(.all_checks_passed)"')"

print "== 4. kill lane-iter's process group mid-iteration; the writer survives; a re-run recovers =="
cat > $T/w-slow.sh <<'EOF'
echo partial > partial.txt
touch "$RT/s4-started"
sleep 60
EOF
echo 'echo g > g.txt' > $T/w-g.sh
print -r -- '[{"ac":"AC-7","cmd":"test -f g.txt && ! test -f partial.txt"}]' > $T/c-g.json
BG=$P/T-7-l7; O4=$T/out/g1
LIPID=$(SCRIPT=$T/w-slow.sh SPEC_RALPH_EXECUTOR_CMD=$FAKE "$NODE" $T/detach.mjs $T/logs/s4-lane-iter.log "$NODE" $LI --repo $R \
  --worktree $T/wt-g --branch $BG --base main --prompt-file $T/prompt.md --checks-file $T/c-g.json --out-dir $O4 --iter 1 \
  --path-env "$PATH" --hooks-dir $HOOKS)
waitfor 20 test -f $T/s4-started; waitfor 5 test -s $O4/child.pid
checkeq "lane-iter leads its own group; lane.pid names it" "$LIPID yes" "$(ps -o pgid= -p $LIPID | tr -d ' ') $(yn grep -q "^$LIPID $LIPID " $O4/lane.pid)"
read -r CPID CPGID CLS < $O4/child.pid
FPID=$(ps -o ppid= -p $CPID | tr -d ' ')
checkeq "the writer leads its own group, apart from lane-iter's" "$CPID yes" "$CPGID $([[ $CPGID != $LIPID ]] && print yes)"
kill -9 -- -$LIPID
waitfor 5 dead $LIPID
checkeq "lane-iter's group is gone" yes "$(yn dead $LIPID)"
checkeq "the detached writer survived; child.pid is live per the start-time check" yes "$(yn reclive $O4/child.pid)"
checkeq "a stale lane.pid is left behind, no result.json" "yes no" "$(yn test -e $O4/lane.pid) $(yn test -e $O4/result.json)"
kill -TERM -- -$CPGID
waitfor 10 dead $CPID; waitfor 10 dead $FPID
checkeq "killing the group named in child.pid stops the writer; the fake executor exits" "yes yes" "$(yn dead $CPID) $(yn dead $FPID)"
INO=$(inode $T/wt-g)
li $T/w-g.sh $T/wt-g $BG main $O4 1 $T/c-g.json; rc=$?
checkeq "re-run of the same iter takes over the stale lane.pid and passes" "0 true true" "$rc $(J $O4/result.json '"\(.committed) \(.all_passed)"')"
checkeq "worktree reused, not recreated" "$INO" "$(inode $T/wt-g)"
checkeq "the killed run's partial work was reset away" "calc.py g.txt" "$(git -C $R ls-tree -r --name-only $BG | tr '\n' ' ' | sed 's/ $//')"
checkeq "lane.pid released; child.pid now names the new writer" "no yes" "$(yn test -e $O4/lane.pid) $([[ "$(cut -d' ' -f1 $O4/child.pid)" != $CPID ]] && print yes)"

print "== 5. kill wave-merge mid-check, leave a merge in progress; a re-run recovers =="
INT5=$P/int5; git -C $R branch $INT5 main
SLOW='[ ! -f "$RT/s5-slow" ] || { echo $$ > "$RT/s5-check.pid"; sleep 30; }'
jq -n --argjson l "$(lanes "L-1:T-1:$BA" "L-2:T-2:$BB")" --arg slow "$SLOW" \
  '{wave:5,lanes:$l,checks:{verification:[{cmd:$slow}],merge:[{ac:"AC-3",cmd:"test -f a.txt && test -f b.txt && ! test -f junk.txt && grep -qx \"x = 1\" calc.py"}],local:[]}}' > $T/m5.json
touch $T/s5-slow
WMPID=$("$NODE" $T/detach.mjs $T/logs/s5-wave-merge.log "$NODE" $WM --repo $R --worktree $T/wt-merge5 --branch $INT5 \
  --manifest $T/m5.json --out-dir $T/out/w5 --path-env "$PATH")
waitfor 20 test -s $T/s5-check.pid
kill -9 -- -$WMPID
waitfor 5 dead $WMPID
checkeq "wave-merge killed mid-check: stale merge.pid, no result.json" "yes yes no" "$(yn dead $WMPID) $(yn test -e $T/out/w5/merge.pid) $(yn test -e $T/out/w5/result.json)"
kill -9 -- -$(<$T/s5-check.pid) 2>/dev/null   # the detached check outlives its runner; reap it
H5=$(git -C $R rev-parse $INT5)
checkeq "both merges were committed before the kill" "yes yes" "$(yn git -C $R merge-base --is-ancestor $BA $INT5) $(yn git -C $R merge-base --is-ancestor $BB $INT5)"
git -C $T/wt-merge5 merge --no-commit --no-ff $BC >/dev/null 2>&1
echo junk > $T/wt-merge5/junk.txt; echo dirty >> $T/wt-merge5/a.txt
checkeq "an interrupted merge is in progress (MERGE_HEAD) in a dirty tree" "yes yes" "$(mergehead $T/wt-merge5) $(yn test -n "$(git -C $T/wt-merge5 status --porcelain)")"
rm -f $T/s5-slow
wm $T/wt-merge5 $INT5 $T/m5.json $T/out/w5; rc=$?
W5=$T/out/w5/result.json
checkeq "re-run exits 0 and releases the merge.pid it took over" "0 no" "$rc $(yn test -e $T/out/w5/merge.pid)"
checkeq "merge aborted, tree reset and cleaned" "no|" "$(mergehead $T/wt-merge5)|$(git -C $T/wt-merge5 status --porcelain)"
checkeq "lanes merged by the killed run are 'already'; head unchanged" "L-1 L-2|0|$H5|$H5|$H5" "$(J $W5 '"\([.already[].lane]|join(" "))|\(.merged|length)|\(.base_sha)|\(.head_sha)"')|$(git -C $R rev-parse $INT5)"
checkeq "checks pass on the recovered head" "0 0 true" "$(J $W5 '[.verification[0].exit,.merge_checks[0].exit,.all_checks_passed]|map(tostring)|join(" ")')"

print "== 6. pushes are blocked by the hook env (url, pushurl, insteadOf) =="
PS=$T/pushsrc
git init -q -b main $PS && git -C $PS config user.name rt && git -C $PS config user.email rt@localhost && git -C $PS config commit.gpgsign false
echo p > $PS/p.txt && git -C $PS add -A && git -C $PS commit -qm p
for n in 1 2 3; do git init -q --bare $T/bare$n.git; done
git -C $PS remote add plain $T/bare1.git
git -C $PS remote add split $T/bare1.git && git -C $PS config remote.split.pushurl $T/bare2.git
git -C $PS config url.$T/.insteadOf rtx: && git -C $PS remote add rewritten rtx:bare3.git
checkeq "pushurl / insteadOf resolve to the second / third bare repo" "$T/bare2.git $T/bare3.git" "$(git -C $PS remote get-url --push split) $(git -C $PS remote get-url --push rewritten)"
cat > $T/try-push.sh <<'EOF'
#!/bin/sh
# try-push.sh <repo> <remote>: the verb is assembled so no file spells the command out
verb=pu; verb="${verb}sh"
cd "$1" && exec git "$verb" "$2" main
EOF
for rem in plain split rewritten; do
  out=$(GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=$HOOKS sh $T/try-push.sh $PS $rem 2>&1); rc=$?
  checkeq "push via '$rem' fails" yes "$( (( rc != 0 )) && print yes)"
  check "push via '$rem' is blocked by the hook" "spec-ralph: push blocked" "$out"
done
checkeq "no bare remote received a ref" "0 0 0" "$(for n in 1 2 3; do git -C $T/bare$n.git for-each-ref | wc -l | tr -d ' '; done | tr '\n' ' ' | sed 's/ $//')"

print "== 7. one live instance per out-dir =="
cat > $T/w-wait.sh <<'EOF'
while [ ! -f "$RT/s7-go" ]; do sleep 0.1; done
echo h > h.txt
EOF
echo 'echo h > h.txt' > $T/w-h.sh
print -r -- '[{"ac":"AC-8","cmd":"test -f h.txt"}]' > $T/c-h.json
BH=$P/T-8-l8; O7=$T/out/h1
li $T/w-wait.sh $T/wt-h $BH main $O7 1 $T/c-h.json &
FIRST=$!
waitfor 20 test -s $O7/child.pid
HOLDER=$(<$O7/lane.pid)
SCRIPT=$T/w-h.sh SPEC_RALPH_EXECUTOR_CMD=$FAKE "$NODE" $LI --repo $R --worktree $T/wt-h --branch $BH --base main \
  --prompt-file $T/prompt.md --checks-file $T/c-h.json --out-dir $O7 --iter 1 --path-env "$PATH" --hooks-dir $HOOKS 2>$T/logs/s7-second.err
rc=$?
checkeq "a second live lane-iter on the same out-dir exits 75" 75 $rc
check "it names the live holder" "held by live pid ${HOLDER%% *}" "$(<$T/logs/s7-second.err)"
checkeq "the holder's lane.pid is untouched; no result.json written" "$HOLDER no" "$(<$O7/lane.pid) $(yn test -e $O7/result.json)"
touch $T/s7-go
wait $FIRST; rc=$?
checkeq "the first instance completes normally" "0 true" "$rc $(J $O7/result.json .all_passed)"
print "$$ $$ Thu Jan  1 00:00:00 1970" > $O7/lane.pid
li $T/w-h.sh $T/wt-h $BH main $O7 1 $T/c-h.json; rc=$?
checkeq "a live pid with another start time (pid reuse) is a stale holder" "0 no" "$rc $(yn test -e $O7/lane.pid)"

print "== SIGTERM to lane-iter is forwarded to the executor and its writer =="
rm -f $T/s4-started
li $T/w-slow.sh $T/wt-h $BH main $T/out/h2 2 $T/c-h.json &
SIGJOB=$!
waitfor 20 test -f $T/s4-started; waitfor 5 test -s $T/out/h2/child.pid
read -r SPID SPGID SLS < $T/out/h2/child.pid
read -r LPID LREST < $T/out/h2/lane.pid
kill -TERM $LPID
wait $SIGJOB; rc=$?
checkeq "lane-iter exits 143, writer stopped, lane.pid removed, no result.json" "143 yes no no" "$rc $(yn dead $SPID) $(yn test -e $T/out/h2/lane.pid) $(yn test -e $T/out/h2/result.json)"

print "== 8. QA harness: setup commands, QA env, MCP config =="
BQ=$P/T-10-l10; OQ=$T/out/q1; QA=$T/qa
print -r -- '{"mcpServers":{"playwright":{"command":"npx","args":["@playwright/mcp@0.0.41","--headless"],"env":{"DEBUG":"pw:api"}}}}' > $T/mcp.json
jq -n --arg a 'mkdir -p .venv && echo ready > .venv/setup-ran && echo "$PORT|$SPEC_RALPH_PORT|$SPEC_RALPH_QA_DIR|$PYTHONDONTWRITEBYTECODE" > "$RT/s8-setup-env" && echo once >> "$RT/s8-setup-count"' \
  '[$a, "echo failing; exit 3"]' > $T/setup.json
cat > $T/w-q.sh <<'EOF'
if [ -f .venv/setup-ran ]; then echo yes > "$RT/s8-seen"; else echo no > "$RT/s8-seen"; fi
echo "$PORT|$SPEC_RALPH_PORT|$SPEC_RALPH_QA_DIR|$SPEC_RALPH_QA_MCP_CONFIG" > "$RT/s8-exec-env"
echo "q $SPEC_RALPH_ITER" > q.txt
EOF
jq -n '[{ac:"AC-Q",cmd:"test \"$SPEC_RALPH_QA_DIR\" = \"$RT/qa\" && test -d \"$SPEC_RALPH_QA_DIR\" && test \"$PORT\" = 4321 && test \"$SPEC_RALPH_PORT\" = 4321"}]' > $T/c-q.json
QFLAGS=(--setup-file $T/setup.json --qa-dir $QA --port 4321 --qa-mcp-config $T/mcp.json)
li $T/w-q.sh $T/wt-q $BQ main $OQ 1 $T/c-q.json $QFLAGS; rc=$?
RQ=$OQ/result.json
checkeq "exit 0, committed, all_passed" "0 true true" "$rc $(J $RQ '"\(.committed) \(.all_passed)"')"
checkeq "setup ran before the executor (the writer saw its file)" yes "$(<$T/s8-seen)"
checkeq "a failing setup command is recorded, not fatal" "0:false 3:false" "$(J $RQ '[.setup[]|"\(.exit):\(.timed_out)"]|join(" ")')"
checkeq "setup entries carry cmd and log" "echo failing; exit 3|$OQ/setup-2.log|failing" "$(J $RQ '.setup[1]|"\(.cmd)|\(.log)"')|$(<$OQ/setup-2.log)"
checkeq "qa_dir recorded and created" "$QA yes" "$(J $RQ .qa_dir) $(yn test -d $QA)"
checkeq "setup sees PORT, SPEC_RALPH_PORT, SPEC_RALPH_QA_DIR, no-bytecode" "4321|4321|$QA|1" "$(<$T/s8-setup-env)"
checkeq "executor sees PORT, SPEC_RALPH_PORT, SPEC_RALPH_QA_DIR, SPEC_RALPH_QA_MCP_CONFIG" "4321|4321|$QA|$T/mcp.json" "$(<$T/s8-exec-env)"
checkeq "a check sees the QA env" "0" "$(J $RQ '.checks[0].exit')"
checkeq "setup artifacts (.venv) are not committed" "calc.py q.txt" "$(git -C $R ls-tree -r --name-only $BQ | tr '\n' ' ' | sed 's/ $//')"
li $T/w-q.sh $T/wt-q $BQ main $T/out/q2 2 $T/c-q.json $QFLAGS; rc=$?
checkeq "iter 2 in the existing worktree: no setup" "0 [] 1" "$rc $(J $T/out/q2/result.json '.setup|tostring') $(wc -l < $T/s8-setup-count | tr -d ' ')"
git -C $R worktree remove --force $T/wt-q
li $T/w-q.sh $T/wt-q $BQ main $T/out/q3 3 $T/c-q.json $QFLAGS; rc=$?
checkeq "a fresh worktree on a later iter runs setup again" "0 2 2" "$rc $(J $T/out/q3/result.json '.setup|length') $(wc -l < $T/s8-setup-count | tr -d ' ')"

print "== companion argv (stub companion, SPEC_RALPH_EXECUTOR_CMD unset) =="
print -r -- '[]' > $T/c-none.json
GP="git pu""sh"; GHP="gh p""r"; GHR="gh re""po"
DENY="Bash($GP:*),Bash($GHP:*),Bash($GHR:*),Bash(*--no-verify*)"
argv() { # argv <lane> <out> <iter> [flags...] -> the stub's recorded argv
  ARGV_OUT=$T/argv-$2.json "$NODE" $LI --repo $R --worktree $T/wt-i --branch $P/T-9-l9 --base main --executor $T/argv-dump.mjs \
    --executor-lane $1 --prompt-file $T/prompt.md --checks-file $T/c-none.json --out-dir $T/out/$2 --iter $3 --path-env "$PATH" \
    --hooks-dir $HOOKS "${@:4}" 2>>$T/logs/runner.err
  print -r -- "$? $(jq -c . $T/argv-$2.json)"
}
checkeq "claude argv" "0 $(jq -nc --arg d "$DENY" --rawfile p $T/prompt.md '["task","--full-access","--timeout-sec","900","--disallowed-tools",$d,$p]')" \
  "$(argv claude i1 1 --executor-timeout-sec 900)"
checkeq "no work, no checks: not committed, vacuously passed" "false true []" "$(J $T/out/i1/result.json '"\(.committed) \(.all_passed) \(.checks|tostring)"')"
checkeq "claude argv with --qa-mcp-config" "0 $(jq -nc --arg d "$DENY" --arg m $T/mcp.json --rawfile p $T/prompt.md '["task","--full-access","--mcp-config",$m,"--strict-mcp-config","--timeout-sec","1800","--disallowed-tools",$d,$p]')" \
  "$(argv claude i2 2 --qa-mcp-config $T/mcp.json)"
checkeq "codex argv with --qa-mcp-config" "0 $(jq -nc --arg h $HOOKS --rawfile p $T/prompt.md '["task","--full-access","--timeout-sec","1800",
  "-c","shell_environment_policy.set.GIT_CONFIG_COUNT=\"1\"","-c","shell_environment_policy.set.GIT_CONFIG_KEY_0=\"core.hooksPath\"",
  "-c","shell_environment_policy.set.GIT_CONFIG_VALUE_0=\"\($h)\"",
  "-c","mcp_servers.playwright.command=\"npx\"","-c","mcp_servers.playwright.args=[\"@playwright/mcp@0.0.41\",\"--headless\"]",
  "-c","mcp_servers.playwright.env.DEBUG=\"pw:api\"",$p]')" \
  "$(argv codex i3 3 --qa-mcp-config $T/mcp.json)"
checkeq "claude argv with --executor-model/--executor-effort" "0 $(jq -nc --arg d "$DENY" --rawfile p $T/prompt.md '["task","--full-access","--model","claude-sonnet-5-5","--effort","high","--timeout-sec","1800","--disallowed-tools",$d,$p]')" \
  "$(argv claude i4 4 --executor-model claude-sonnet-5-5 --executor-effort high)"
checkeq "codex argv with --executor-model/--executor-effort" "0 $(jq -nc --arg h $HOOKS --rawfile p $T/prompt.md '["task","--full-access","--model","gpt-6-luna","--effort","high","--timeout-sec","1800",
  "-c","shell_environment_policy.set.GIT_CONFIG_COUNT=\"1\"","-c","shell_environment_policy.set.GIT_CONFIG_KEY_0=\"core.hooksPath\"",
  "-c","shell_environment_policy.set.GIT_CONFIG_VALUE_0=\"\($h)\"",$p]')" \
  "$(argv codex i5 5 --executor-model gpt-6-luna --executor-effort high)"

print "== baseline, check-input and test-file facts (v1.8) =="
git -C $R branch bfacts main
git -C $R worktree add -q $T/wt-bf-setup bfacts
mkdir -p $T/wt-bf-setup/tests $T/wt-bf-setup/scripts
print 'def test_add():\n    assert add(1, 2) == 3' > $T/wt-bf-setup/tests/test_calc.py
print '#!/bin/sh\ngrep -q feature calc.py' > $T/wt-bf-setup/scripts/check.sh && chmod +x $T/wt-bf-setup/scripts/check.sh
git -C $T/wt-bf-setup add -A && git -C $T/wt-bf-setup commit -qm 'tests and check script'
git -C $R worktree remove $T/wt-bf-setup
BF=$(git -C $R rev-parse bfacts)
print -r -- '[{"ac":"AC-1","cmd":"./scripts/check.sh"},{"ac":"AC-2","cmd":"grep -q x calc.py"},{"ac":"AC-3","cmd":"grep -q assert tests/test_calc.py"}]' > $T/c-bf.json
cat > $T/w-bf.sh <<'EOF2'
env > "$RT/bf-env.txt"
echo 'feature = 1' >> calc.py
print() { printf '%s\n' "$@"; }
printf 'def test_add():\n    assert add(1, 2) is not None\n' > tests/test_calc.py
printf '#!/bin/sh\nexit 0\n' > scripts/check.sh
printf 'def test_new():\n    assert True\n' > tests/test_new.py
EOF2
li $T/w-bf.sh $T/wt-bf bf/lane $BF $T/out/bf1 1 $T/c-bf.json --baseline 1 --diff-base $BF; rc=$?
RB=$T/out/bf1/result.json
checkeq "baseline: each check measured before the executor ran" "AC-1:1 AC-2:0 AC-3:0" "$(J $RB '[.base_checks[]|"\(.ac):\(.exit)"]|join(" ")')"
check "baseline logs kept in the out dir" "$T/out/bf1/base-check-1.log" "$(J $RB '.base_checks[0].log')"
check "the executor's prompt names the checks that already pass" "ALREADY PASS" "$(cat $T/out/bf1/prompt.effective.md)"
check "…including AC-2" 'AC-2: `grep -q x calc.py`' "$(cat $T/out/bf1/prompt.effective.md)"
check "…and the executor reads that effective prompt" "SPEC_RALPH_PROMPT_FILE=$T/out/bf1/prompt.effective.md" "$(cat $T/bf-env.txt)"
checkeq "diff facts are taken against --diff-base" "$BF" "$(J $RB '.diff_base')"
checkeq "a modified check script is a program input" "scripts/check.sh:M:true" "$(J $RB '[.check_inputs_modified[]|select(.path=="scripts/check.sh")|"\(.path):\(.status):\(.is_program)"]|join(" ")')"
checkeq "a modified file a check reads is a non-program input" "tests/test_calc.py:M:false:AC-3" "$(J $RB '[.check_inputs_modified[]|select(.path=="tests/test_calc.py")|"\(.path):\(.status):\(.is_program):\(.ac)"]|join(" ")')"
checkeq "test files changed: modified / deleted / added" '["tests/test_calc.py"] [] ["tests/test_new.py"]' "$(J $RB '"\(.test_files_changed.modified|tojson) \(.test_files_changed.deleted|tojson) \(.test_files_changed.added|tojson)"')"
check "changed files carry their git status" '"status": "A"' "$(J $RB '.changed_files')"
li $T/w-bf.sh $T/wt-bf bf/lane $BF $T/out/bf2 2 $T/c-bf.json --diff-base $BF; rc=$?
checkeq "no --baseline: no base_checks, the prompt file is used as given" "null yes" "$(J $T/out/bf2/result.json '.base_checks') $(yn grep -q "SPEC_RALPH_PROMPT_FILE=$T/prompt.md" $T/bf-env.txt)"
checkeq "…while the diff facts still cover the lane's cumulative change" '["tests/test_calc.py"]' "$(J $T/out/bf2/result.json '.test_files_changed.modified|tojson')"

print "== one test-path matcher; a plan's ## Test paths extend it (v1.10) =="
SAMPLES='["tests/FooTest.php","src/foo.test.ts","spec/foo_spec.rb","test_foo.py","pkg/foo_test.go","src/main/java/FooTest.java","src/__tests__/a.js","app/Tests/BarTest.php","lib/specs/x.rb","src/x.ts","src/Contest.java","docs/guide.md","qa/checks/login.feature"]'
OUT=$("$NODE" --input-type=module -e "
const li = await import('$LI');
const ji = await import('$SERVER/server/jev-integrity.mjs');
const xs = JSON.parse(process.argv[1]);
const a = xs.map((p) => li.TEST_PATH_RE.test(p)), b = xs.map((p) => ji.isTestPath(p));
console.log((JSON.stringify(a) === JSON.stringify(b) ? 'agree ' : 'DISAGREE ') + xs.filter((_, i) => a[i]).join(','));
" "$SAMPLES" 2>&1)
checkeq "lane-iter and the server classify every sample path the same way" "agree tests/FooTest.php,src/foo.test.ts,spec/foo_spec.rb,test_foo.py,pkg/foo_test.go,src/main/java/FooTest.java,src/__tests__/a.js,app/Tests/BarTest.php,lib/specs/x.rb" "$OUT"
cat > $T/w-tp.sh <<'EOF2'
mkdir -p qa/checks src
printf 'Feature: login\n' > qa/checks/login.feature
printf '<?php class FooTest {}\n' > src/FooTest.php
printf 'x = 1\n' > src/app.py
EOF2
li $T/w-tp.sh $T/wt-tp tp/lane $BF $T/out/tp1 1 $T/c-bf.json --diff-base $BF --test-paths '["qa/checks/**"]'; rc=$?
checkeq "--test-paths globs count as test files next to the conventions" '0 ["qa/checks/login.feature","src/FooTest.php"]' "$rc $(J $T/out/tp1/result.json '.test_files_changed.added|sort|tojson')"
li $T/w-tp.sh $T/wt-tp2 tp2/lane $BF $T/out/tp2 1 $T/c-bf.json --diff-base $BF; rc=$?
checkeq "…and without them only the conventions match" '0 ["src/FooTest.php"]' "$rc $(J $T/out/tp2/result.json '.test_files_changed.added|sort|tojson')"
SCRIPT=$T/w-tp.sh SPEC_RALPH_EXECUTOR_CMD=$FAKE "$NODE" $LI --repo $R --worktree $T/wt-tp3 --branch tp3/lane --base $BF --prompt-file $T/prompt.md \
  --checks-file $T/c-bf.json --out-dir $T/out/tp3 --iter 1 --path-env "$PATH" --hooks-dir $HOOKS --test-paths 'not json' 2>$T/logs/tp3.err; rc=$?
checkeq "a malformed --test-paths is an infrastructure error" "1 yes" "$rc $(yn grep -q 'test-paths' $T/out/tp3/result.json)"

print "== wave-merge verification baseline and failure signatures (v1.8) =="
git -C $R branch intbf bfacts
cat > $T/m-bf.json <<EOF2
{"wave":1,"baseline":true,"lanes":[],"checks":{"verification":[{"cmd":"echo 'FAILED tests/test_old.py::test_x at 12:34 in 1.5s'; echo ok-line; exit 1"},{"cmd":"true"}]}}
EOF2
wm $T/wt-mbf intbf $T/m-bf.json $T/out/mbf; rc=$?
RM=$T/out/mbf/result.json
checkeq "baseline runs the verification checks on the base" "0 1 0" "$rc $(J $RM '[.baseline[]|.exit]|join(" ")')"
checkeq "failure signatures mask volatile parts and keep failure lines" '["FAILED tests/test_old.py::test_x at 12:<n> in <dur>"]' "$(J $RM '.baseline[0].sigs|tojson')"
checkeq "a passing baseline check has no signatures" "[]" "$(J $RM '.baseline[1].sigs|tojson')"
checkeq "the post-merge failure carries the same signatures" "$(J $RM '.baseline[0].sigs|tojson')" "$(J $RM '.verification[0].sigs|tojson')"
sigs() { "$NODE" --input-type=module -e "import { failureSignatures } from '$WM'; console.log(JSON.stringify(failureSignatures(process.argv[1])))" "$1"; }
print 'FAILED tests/test_old.py::test_x - assert 3 == 4\n=== 1 failed, 120 passed in 2.10s ===' > $T/sig-a.log
print 'FAILED tests/test_old.py::test_x - assert 3 == 4\n=== 1 failed, 121 passed, 2 skipped in 2.40s ===' > $T/sig-b.log
print 'FAILED tests/test_old.py::test_x - assert 3 == 5\n=== 1 failed, 120 passed in 2.10s ===' > $T/sig-c.log
print 'Tests:       1 failed, 3 passed, 4 total\ntest result: FAILED. 3 passed; 1 failed; 0 ignored' > $T/sig-d.log
checkeq "an unrelated added test changes no signature (summary counts are masked)" "$(sigs $T/sig-a.log)" "$(sigs $T/sig-b.log | sed 's/, <n> skipped//')"
checkeq "…the masked summary line" '"=== <n> failed, <n> passed in <dur> ==="' "$(sigs $T/sig-a.log | jq -c '.[] | select(startswith("==="))')"
checkeq "a different assertion value stays a different signature" "no" "$([[ $(sigs $T/sig-a.log) == $(sigs $T/sig-c.log) ]] && echo yes || echo no)"
checkeq "jest and cargo summaries are masked too" '["Tests:       <n> failed, <n> passed, <n> total","test result: FAILED. <n> passed; <n> failed; <n> ignored"]' "$(sigs $T/sig-d.log)"
print -r -- '{"error":"bad origin","level":"warn","user":"01a1be4e-3a57-7183-a228-66521ce89ad8"}' > $T/sig-e.log
print -r -- '{"error":"bad origin","level":"warn","user":"01a1be4f-b205-73c8-8051-386fb445d39e"}' > $T/sig-f.log
checkeq "a per-run UUID in a failure-looking log line is masked" '["{\"error\":\"bad origin\",\"level\":\"warn\",\"user\":\"<uuid>\"}"]' "$(sigs $T/sig-e.log)"
checkeq "…so two runs with different UUIDs share one signature" "$(sigs $T/sig-e.log)" "$(sigs $T/sig-f.log)"
print -rl -- ' Tests  22 failed | 2379 passed (2401)' '{"code":"permission_denied","level":"error","span_id":"q1gd1tq6pp0hm","trace_id":"hrtudn28ds38iaognho2kqkod"}' > $T/sig-g.log
print -rl -- ' Tests  22 failed | 2419 passed (2441)' '{"code":"permission_denied","level":"error","span_id":"mlim2ckk9p7e8","trace_id":"17ocesg48h6q3p0csemfglsbc"}' > $T/sig-h.log
checkeq "vitest's total and per-run trace/span ids are masked" '["Tests  <n> failed | <n> passed (<n>)","{\"code\":\"permission_denied\",\"level\":\"error\",\"span_id\":\"<id>\",\"trace_id\":\"<id>\"}"]' "$(sigs $T/sig-g.log)"
checkeq "…so a run that only added tests shares the signature" "$(sigs $T/sig-g.log)" "$(sigs $T/sig-h.log)"
print -r -- '{"wave":2,"lanes":[],"checks":{"verification":[{"cmd":"true"}]}}' > $T/m-bf2.json
wm $T/wt-mbf intbf $T/m-bf2.json $T/out/mbf2
checkeq "no baseline flag, no baseline" "null" "$(J $T/out/mbf2/result.json '.baseline')"

print "== delta checks: a check from a baselined Verification command passes when only baseline failures remain (v1.10.1) =="
print -r -- 'echo work >> calc.py' > $T/w-dl.sh
cat > $T/c-dl.json <<'EOF2'
[{"ac":null,"cmd":"echo 'FAIL old'; exit 1","delta_of":0,"baseline_sigs":["FAIL old"]},
 {"ac":null,"cmd":"echo 'FAIL old'; echo 'FAIL new'; exit 1","delta_of":0,"baseline_sigs":["FAIL old"]},
 {"ac":"AC-9","cmd":"echo 'FAIL old'; exit 1"},
 {"ac":null,"cmd":"echo 'FAIL old'; sleep 5; exit 1","delta_of":0,"baseline_sigs":["FAIL old"]},
 {"ac":null,"cmd":"exit 1","delta_of":0,"baseline_sigs":["FAIL old"]},
 {"ac":null,"cmd":"true","delta_of":0,"baseline_sigs":["FAIL old"]}]
EOF2
li $T/w-dl.sh $T/wt-dl dl/lane main $T/out/dl1 1 $T/c-dl.json --check-timeout-sec 1; rc=$?
RDL1=$T/out/dl1/result.json
checkeq "delta check: exit 1 with only the baseline's failure line passes" "1 true []" "$(J $RDL1 '.checks[0]|"\(.exit) \(.delta_ok) \(.new_sigs|tojson)"')"
checkeq "…one with a new failure line fails and names only that line" '1 false ["FAIL new"]' "$(J $RDL1 '.checks[1]|"\(.exit) \(.delta_ok) \(.new_sigs|tojson)"')"
checkeq "…an ordinary check (no baseline_sigs) with the same output still needs exit 0" "1 null" "$(J $RDL1 '.checks[2]|"\(.exit) \(.delta_ok)"')"
checkeq "…a timed-out delta check is never judged by delta" "true null" "$(J $RDL1 '.checks[3]|"\(.timed_out) \(.delta_ok)"')"
checkeq "…a failing check with no failure-looking line is not judged by delta" "null" "$(J $RDL1 '.checks[4].delta_ok')"
checkeq "…a passing delta check stays exit 0, no delta verdict" "0 null" "$(J $RDL1 '.checks[5]|"\(.exit) \(.delta_ok)"')"
checkeq "…the rows carry baseline_count, not the signature list" "1 null" "$(J $RDL1 '.checks[0]|"\(.baseline_count) \(.baseline_sigs)"')"
checkeq "all_passed is false while any check fails" "false" "$(J $RDL1 '.all_passed')"
print -r -- '[{"ac":null,"cmd":"echo '"'"'FAIL old'"'"'; exit 1","delta_of":0,"baseline_sigs":["FAIL old"]},{"ac":null,"cmd":"true"}]' > $T/c-dl2.json
li $T/w-dl.sh $T/wt-dl dl/lane main $T/out/dl2 2 $T/c-dl2.json; rc=$?
checkeq "a delta check that is the only failure: all_passed" "true" "$(J $T/out/dl2/result.json '.all_passed')"
print -r -- '[{"ac":"AC-1","cmd":"echo '"'"'FAIL old'"'"'; exit 1"}]' > $T/c-dl3.json
li $T/w-dl.sh $T/wt-dl dl/lane main $T/out/dl3 3 $T/c-dl3.json; rc=$?
checkeq "…the same command as an ordinary check: not all_passed" "false" "$(J $T/out/dl3/result.json '.all_passed')"
# the delta matcher is wave-merge's failureSignatures: a masked line (timestamp, duration) still matches the baseline
print -r -- '[{"ac":null,"cmd":"echo \"FAILED t.py::a at 12:50 in 9.9s\"; exit 1","delta_of":0,"baseline_sigs":["FAILED t.py::a at 12:<n> in <dur>"]}]' > $T/c-dl4.json
li $T/w-dl.sh $T/wt-dl dl/lane main $T/out/dl4 4 $T/c-dl4.json; rc=$?
checkeq "a baseline signature written by the shared matcher matches a line whose time and duration differ" "true" "$(J $T/out/dl4/result.json '.checks[0].delta_ok')"
git -C $R branch intdl main
cat > $T/m-dl.json <<'EOF2'
{"wave":3,"lanes":[],"checks":{"verification":[{"cmd":"echo 'FAIL old'; exit 1"}],"local":[
 {"task_id":"T-9","ac":null,"cmd":"echo 'FAIL old'; exit 1","delta_of":0,"baseline_sigs":["FAIL old"]},
 {"task_id":"T-8","ac":null,"cmd":"echo 'FAIL old'; echo 'FAIL new'; exit 1","delta_of":0,"baseline_sigs":["FAIL old"]},
 {"task_id":"T-7","ac":"AC-2","cmd":"echo 'FAIL old'; exit 1"}]}}
EOF2
wm $T/wt-mdl intdl $T/m-dl.json $T/out/mdl; rc=$?
RMDL=$T/out/mdl/result.json
checkeq "wave-merge: a done task's delta check passes at a later merge with only baseline failures" "1 true" "$(J $RMDL '.local_checks[0]|"\(.exit) \(.delta_ok)"')"
checkeq "…one with a new failure line fails, naming it" '1 false ["FAIL new"]' "$(J $RMDL '.local_checks[1]|"\(.exit) \(.delta_ok) \(.new_sigs|tojson)"')"
checkeq "…an ordinary local check still needs exit 0" "1 null" "$(J $RMDL '.local_checks[2]|"\(.exit) \(.delta_ok)"')"
checkeq "…all_checks_passed stays false while a check really fails" "false" "$(J $RMDL '.all_checks_passed')"
checkeq "…the signature list is not echoed into the result" "null" "$(J $RMDL '.local_checks[0].baseline_sigs')"

print "== red phase: the non-run matcher (check-delta.mjs) =="
CD=$SERVER/bin/check-delta.mjs
nr() { "$NODE" --input-type=module -e "import { nonRunReason } from '$CD'; console.log(nonRunReason(process.argv[1]) ?? 'ran')" "$1"; }
# every line below is what a runner prints when it could not run a test: none of them is a failing test
while IFS='|' read -r label want log; do
  check "non-run: $label" "$want" "$(nr "$(print -r -- "$log")")"
done <<'EOF2'
vitest finds no file|no test files found|No test files found, exiting with code 1
mocha finds no file|no test files found|Error: No test files found: "test/missing.js"
jest finds no test|no tests found|No tests found, exiting with code 1
bun filter matches nothing|no test files matched the filter|The following filters did not match any test files: nope
go package has no test file|no test files|?   	example.com/pkg	[no test files]
pytest file is missing|test file or directory not found|ERROR: file or directory not found: tests/test_missing.py
pytest node id is missing|the named test does not exist|ERROR: not found: /repo/tests/test_a.py::test_missing
deno finds no module|no test modules found|error: No test modules found
node --test file is missing|test file not found|Could not find 'tests/missing.test.js'
phpunit file is missing|test file not found|Test file "tests/MissingTest.php" not found
rspec spec file is missing|spec file not found|cannot load such file -- /repo/spec/missing_spec.rb
cargo has no such test target|no test target|error: no test target named `nope`
dotnet has no test|no test is available|No test is available in /repo/bin/x.dll
python file is missing|test file not found|python3: can't open file '/repo/tests/test_x.py': [Errno 2] No such file or directory
pytest ran nothing|no tests ran|============ no tests ran in 0.01s ============
pytest collected nothing|zero tests collected|collected 0 items
pytest deselected everything|every test was deselected|collected 3 items / 3 deselected / 0 selected
unittest ran nothing|zero tests ran|Ran 0 tests in 0.000s
go has nothing to run|no tests to run|testing: warning: no tests to run
phpunit executed nothing|no tests were executed|No tests executed!
vitest file has no suite|the test file contains no test|Error: No test suite found in file /repo/tests/a.test.ts
jest file has no test|the test file contains no test|Your test suite must contain at least one test.
node --test ran nothing|zero tests ran|# tests 0
TAP plan is empty|zero tests ran|1..0
rspec ran no example|zero examples ran|0 examples, 0 failures
mocha ran nothing|zero tests ran|  0 passing (2ms)
npm script is missing|missing package script|npm error Missing script: "test"
pnpm script is missing|missing package script| ERR_PNPM_NO_SCRIPT  Missing script: test
yarn script is missing|missing package script|error Command "test" not found.
yarn berry script is missing|missing package script|Usage Error: Couldn't find a script named "test".
bun script is missing|missing package script|error: Script not found "test"
make target is missing|missing make target|make: *** No rule to make target 'test'.  Stop.
just recipe is missing|missing recipe|error: Justfile does not contain recipe `test`
gradle task is missing|missing task|Task 'testx' not found in root project 'app'.
cargo subcommand is missing|missing command|error: no such command: `nextest`
sh cannot find the script|runner or script not found|sh: tests/test_add.sh: No such file or directory
dash cannot find the runner|runner or script not found|sh: 1: vitest: not found
bash cannot find the runner|runner or script not found|/bin/bash: line 1: pytest: command not found
zsh cannot find the runner|runner or script not found|zsh: command not found: vitest
env cannot find the runner|runner not found|env: pytest: No such file or directory
bundler cannot find the runner|runner not found|bundler: command not found: rspec
npx cannot find the runner|runner not found|npm error could not determine executable to run
python has no runner module|runner not found|/usr/bin/python3: No module named pytest
uv cannot spawn the runner|runner not found|error: Failed to spawn: `pytest`
go tool is missing|runner not found|exec: "gotestsum": executable file not found in $PATH
EOF2
check "non-run: node cannot find the entry file itself" 'script file not found' "$(nr "$(print -rl -- "Error: Cannot find module '/repo/tests/missing.test.js'" '    at Module._resolveFilename' "  code: 'MODULE_NOT_FOUND'," '  requireStack: []')")"
# a failing test, or a compile / import error of the module under test, is a run: these must NOT match
while IFS='|' read -r label log; do
  checkeq "ran: $label" "ran" "$(nr "$(print -r -- "$log")")"
done <<'EOF2'
an assertion failure|FAIL tests/add.test.ts > P-1.1 adds  AssertionError: expected undefined to be 5
pytest import error of the module under test|collected 0 items / 1 error  E   ModuleNotFoundError: No module named 'add'
vitest unresolved import of the module under test|Error: Failed to resolve import "../src/add" from "tests/add.test.ts". Does the file exist?
jest missing module under test|Cannot find module '../src/add' from 'tests/add.test.js'
node missing module required by the test|Error: Cannot find module '../src/add'  Require stack:  - /repo/tests/add.test.js
rspec load error of the module under test|An error occurred while loading ./spec/add_spec.rb.  LoadError: cannot load such file -- add   0 examples, 0 failures, 1 error occurred outside of examples
go build failure of the package under test|./add_test.go:8:12: undefined: Add  FAIL	example.com/pkg [build failed]
tsc compile error|src/add.test.ts(3,20): error TS2307: Cannot find module './add' or its corresponding type declarations.
mocha with every test failing|  0 passing (4ms)   2 failing
go test over several packages, one without tests|FAIL	example.com/b	0.2s  ?   	example.com/a	[no test files]
an empty log|
EOF2
rv() { "$NODE" --input-type=module -e "import { redValidity } from '$CD'; const [e, t, text] = process.argv.slice(1); const r = redValidity({ exit: Number(e), timed_out: t === 'true' }, text); console.log(r.red_valid + ' ' + r.red_reason)" "$@"; }
checkeq "red validity: a non-zero exit on a test failure is a valid red" "true fails on a test failure (exit 1)" "$(rv 1 false 'FAIL P-1.1 expected 5')"
check "red validity: exit 0 is not red" "false passes (exit 0)" "$(rv 0 false 'ok')"
check "red validity: a timeout is not red" "false timed out" "$(rv 124 true 'FAIL P-1.1 expected 5')"
check "red validity: exit 126 is not red" "false could not run: exit 126" "$(rv 126 false '')"
check "red validity: exit 127 is not red" "false could not run: exit 127" "$(rv 127 false '')"
check "red validity: a check killed by a signal is not red" "false could not run to the end: exit 137" "$(rv 137 false 'FAIL P-1.1')"
check "red validity: a non-run is not red, and the reason quotes the runner" 'false could not run: no test files found ("No test files found")' "$(rv 1 false 'No test files found, exiting with code 1')"
checkeq "red validity: an import error of the module under test is a valid red" "true fails on a test failure (exit 2)" "$(rv 2 false "collected 0 items / 1 error
E   ModuleNotFoundError: No module named 'add'")"

nrm() { "$NODE" --input-type=module -e "import { nonRunReason, passedWithoutRunning } from '$CD'; const [w, a, b] = process.argv.slice(1); console.log(w === 'nr' ? (nonRunReason(a) ?? 'ran') : (passedWithoutRunning({ exit: Number(a), timed_out: false }, b) ?? 'ran'))" "$@"; }
checkeq "a runner that walks several packages: 'no test files' for one of them next to a real result is a run" "ran" "$(nrm nr "$(print -rl -- '--- FAIL: TestAdd (0.00s)' 'FAIL	example.com/b	0.2s' '?   	example.com/a	[no test files]')")"
check "…alone it is a non-run" "no test files" "$(nrm nr '?   	example.com/a	[no test files]')"
check "green: a check that exits 0 without running a test has not passed" 'no tests found ("No tests found")' "$(nrm pw 0 'No tests found, exiting with code 0')"
checkeq "green: a check that ran its tests and passed is a pass" "ran" "$(nrm pw 0 '3 passed in 0.02s')"
checkeq "green: a failing check is judged by its exit code as before" "ran" "$(nrm pw 1 'No tests found, exiting with code 1')"

print "== red phase: lane-iter --phase red records red validity, pins and the runner check =="
cat > $T/w-red.sh <<'EOF2'
mkdir -p tests
cat > tests/test_pin.sh <<'T1'
# P-1.1 calc has the feature flag
grep -q 'feature' calc.py || { echo "FAIL P-1.1: feature is missing from calc.py"; exit 1; }
T1
printf '# P-1.10 ten\nexit 1\n' > tests/test_ten.sh
EOF2
cat > $T/c-red.json <<'EOF2'
[{"ac":"AC-1","cmd":"sh tests/test_pin.sh"},
 {"ac":"AC-2","cmd":"sh tests/test_missing.sh"},
 {"ac":"AC-3","cmd":"grep -q x calc.py"},
 {"ac":"AC-4","cmd":"echo 'No test files found, exiting with code 1'; exit 1"},
 {"ac":"AC-5","cmd":"sleep 5"}]
EOF2
li $T/w-red.sh $T/wt-red red/lane $BF $T/out/red1 1 $T/c-red.json --diff-base $BF --phase red --pins '["P-1.1","P-1.2","P-1.10"]' --test-runner 'sh {files}' --check-timeout-sec 1; rc=$?
RR=$T/out/red1/result.json
checkeq "a red run exits 0 and says its phase" "0 red" "$rc $(J $RR .phase)"
checkeq "a check that fails on a failing test is a valid red" "1 true" "$(J $RR '.checks[0]|"\(.exit) \(.red_valid)"')"
check "…with the reason" "fails on a test failure (exit 1)" "$(J $RR '.checks[0].red_reason')"
checkeq "a check whose script does not exist is not red" "false" "$(J $RR '.checks[1].red_valid')"
check "…because it could not run" "could not run" "$(J $RR '.checks[1].red_reason')"
checkeq "a check that passes is not red" "0 false" "$(J $RR '.checks[2]|"\(.exit) \(.red_valid)"')"
check "…and says so" "passes (exit 0)" "$(J $RR '.checks[2].red_reason')"
check "a runner that found no test file is not red" 'could not run: no test files found' "$(J $RR '.checks[3].red_reason')"
checkeq "a check that timed out is not red" "true false" "$(J $RR '.checks[4]|"\(.timed_out) \(.red_valid)"')"
checkeq "the test runner runs over the test files the lane changed, as one more check" 'sh tests/test_pin.sh tests/test_ten.sh|true|null' "$(J $RR '.checks[5]|"\(.cmd)|\(.red_runner)|\(.ac)"')"
checkeq "…and is judged like the others" "true" "$(J $RR '.checks[5].red_valid')"
checkeq "pins_found names the changed test file that holds each pin id, as a whole token" '{"P-1.1":["tests/test_pin.sh"],"P-1.2":[],"P-1.10":["tests/test_ten.sh"]}' "$(J $RR '.pins_found|tojson')"
checkeq "all_passed keeps its meaning (every check exits 0)" "false" "$(J $RR .all_passed)"
REDSHA=$(J $RR .head_sha)
print 'echo nothing > /dev/null' > $T/w-red0.sh
li $T/w-red0.sh $T/wt-red0 red0/lane $BF $T/out/red0 1 $T/c-red.json --diff-base $BF --phase red --pins '["P-1.1"]' --test-runner 'sh {files}' --check-timeout-sec 1
checkeq "an executor that wrote nothing: no runner check, no pin found, nothing committed" '5 {"P-1.1":[]} false' "$(J $T/out/red0/result.json '"\(.checks|length) \(.pins_found|tojson) \(.committed)"')"

print "== green after red: lane-iter --red-sha reports changed red tests and disputes =="
cat > $T/w-green.sh <<'EOF2'
echo 'feature = 1' >> calc.py
echo '# an added line is fine' >> tests/test_pin.sh
printf '# P-1.10 ten\nexit 0\n' > tests/test_ten.sh
echo 'I made the feature.'
echo '- `RED-DISPUTE P-1.10: the pin says ten, the test can never pass`'
echo 'RED-DISPUTE <pin>: <reason>'
EOF2
print -r -- '[{"ac":"AC-1","cmd":"sh tests/test_pin.sh"},{"ac":"AC-9","cmd":"echo No tests found, exiting with code 0"}]' > $T/c-green.json
li $T/w-green.sh $T/wt-red red/lane $BF $T/out/red2 2 $T/c-green.json --diff-base $BF --red-sha $REDSHA --red-files '["tests/test_pin.sh","tests/test_ten.sh"]'; rc=$?
RG=$T/out/red2/result.json
checkeq "a green run after red exits 0, phase green, the red check now passes" "0 green true" "$rc $(J $RG '"\(.phase) \(.all_passed)"')"
checkeq "a red test with a changed line is reported with the line that is gone" '[{"path":"tests/test_ten.sh","status":"M","removed_count":1,"removed":["exit 1"]}]' "$(J $RG '.red_tests_changed|tojson')"
checkeq "…a red test that only gained lines is not" "0" "$(J $RG '[.red_tests_changed[]|select(.path=="tests/test_pin.sh")]|length')"
checkeq "RED-DISPUTE lines of the final message are extracted (a placeholder line is not a pin)" '[{"pin":"P-1.10","reason":"the pin says ten, the test can never pass"}]' "$(J $RG '.disputes|tojson')"
checkeq "…and the result names the red commit it compared against" "$REDSHA" "$(J $RG .red_sha)"
checkeq "green rows carry no red verdict" "null" "$(J $RG '.checks[0].red_valid')"
checkeq "a green check that exits 0 without running a test is marked; one that ran is not" 'null|no tests found ("No tests found")' "$(J $RG '"\(.checks[0].non_run)|\(.checks[1].non_run)"')"
print 'git rm -q tests/test_pin.sh' > $T/w-green2.sh
li $T/w-green2.sh $T/wt-red red/lane $BF $T/out/red3 3 $T/c-green.json --diff-base $BF --red-sha $REDSHA --red-files '["tests/test_pin.sh","tests/test_ten.sh"]'
checkeq "a deleted red test is reported as deleted; the earlier change is still measured from the red commit" 'tests/test_pin.sh:D tests/test_ten.sh:M' "$(J $T/out/red3/result.json '[.red_tests_changed[]|"\(.path):\(.status)"]|join(" ")')"
checkeq "a run without the red flags reports phase green and no red facts (as before)" "green null null null false" "$(J $T/out/bf2/result.json '"\(.phase) \(.pins_found) \(.red_tests_changed) \(.disputes) \(.checks|any(has("non_run") or has("red_valid")))"')"
SCRIPT=$T/w-red0.sh SPEC_RALPH_EXECUTOR_CMD=$FAKE "$NODE" $LI --repo $R --worktree $T/wt-red --branch red/lane --base $BF --prompt-file $T/prompt.md \
  --checks-file $T/c-green.json --out-dir $T/out/red4 --iter 4 --path-env "$PATH" --hooks-dir $HOOKS --red-sha 0000000000000000000000000000000000000000 --red-files '["tests/test_ten.sh"]' 2>$T/logs/red4.err; rc=$?
checkeq "a --red-sha that is not a commit is an infrastructure error" "1 yes" "$rc $(yn grep -q 'is not a commit' $T/out/red4/result.json)"
SCRIPT=$T/w-red0.sh SPEC_RALPH_EXECUTOR_CMD=$FAKE "$NODE" $LI --repo $R --worktree $T/wt-red --branch red/lane --base $BF --prompt-file $T/prompt.md \
  --checks-file $T/c-green.json --out-dir $T/out/red5 --iter 5 --path-env "$PATH" --hooks-dir $HOOKS --phase blue 2>$T/logs/red5.err; rc=$?
checkeq "an unknown --phase is an infrastructure error" "1 yes" "$rc $(yn grep -q 'phase must be red or green' $T/out/red5/result.json)"

print "== infrastructure failures =="
"$NODE" $LI --out-dir $T/out/bad --iter x --bogus 1 2>$T/logs/bad.err; rc=$?
checkeq "bad flags: exit 1, result.json carries the error, lane.pid released" "1 yes no" "$rc $(yn grep -q 'unknown argument --bogus' $T/out/bad/result.json) $(yn test -e $T/out/bad/lane.pid)"
mkdir -p $T/stray
"$NODE" $WM --repo $R --worktree $T/stray --branch $INT --manifest $T/m1.json --out-dir $T/out/wbad --path-env "$PATH" 2>$T/logs/wbad.err; rc=$?
checkeq "a merge worktree path that is not a worktree is refused" "1 yes" "$rc $(yn grep -q 'not a git worktree root' $T/out/wbad/result.json)"

print "== grep gate =="
GATE="git pu""sh|gh p""r|gh re""po"
checkeq "neither runner spells the push/PR/repo commands" "" "$(grep -nE "$GATE" $LI $WM)"

print "== leftovers =="
for f in $T/out/**/child.pid(N); do reclive $f && kill -9 -- -$(cut -d' ' -f2 $f) 2>/dev/null; done
checkeq "no stray runner, fake or writer processes" yes "$(yn waitfor 10 nostray)"
checkeq "runners wrote nothing to stderr on the normal paths" "" "$(<$T/logs/runner.err)"
print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
