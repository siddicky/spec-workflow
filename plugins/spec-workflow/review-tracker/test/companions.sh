#!/bin/zsh
# grok companion: OS read-only sandbox (macOS sandbox-exec) and loud failure on an unfinished turn.
# Runs offline against a fake grok binary (GROK_BIN); no model calls.
set -u
TD=${RT_TD:-${0:A:h}}
C=$TD/../companions/grok/0.3.0/scripts/grok-companion.mjs
T=/tmp/rt-companions; rm -rf $T && mkdir -p $T/bin
pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:400}"; fi }

# Fake grok: FAKE_MODE=write tries a git commit and an interpreter write in its cwd, then answers.
cat > $T/bin/grok <<'EOF'
#!/bin/sh
case "$FAKE_MODE" in
  write)
    git commit -q --allow-empty -m fake >/dev/null 2>&1 && echo "commit=ok" >> "$FAKE_LOG" || echo "commit=denied" >> "$FAKE_LOG"
    python3 -c 'open("py.txt","w").write("x")' >/dev/null 2>&1 && echo "py=ok" >> "$FAKE_LOG" || echo "py=denied" >> "$FAKE_LOG"
    printf '%s\n' '{"text":"review body\nVERDICT: SHIP","stopReason":"end_turn","modelUsage":{"grok-fake":{}}}' ;;
  cancelled)
    echo 'permission required: run_terminal_command ls was not run, as a headless run cannot ask for approval' >&2
    printf '%s\n' '{"text":"I will read the files next.","stopReason":"cancelled"}' ;;
  silent) : ;;
  hang) sleep 30 ;;
  chatty) i=0; while [ $i -lt 40 ]; do echo "working $i" >&2; i=$((i+1)); sleep 0.1; done
    printf '%s\n' '{"text":"review body\nVERDICT: SHIP","stopReason":"end_turn","modelUsage":{"grok-fake":{}}}' ;;
  blank) printf '%s\n' '{"text":"  ","stopReason":"end_turn"}' ;;
esac
exit 0
EOF
chmod +x $T/bin/grok
export GROK_BIN=$T/bin/grok GROK_PLUGIN_STATE_DIR=$T/state FAKE_LOG=$T/fake.log   # the fake logs outside the repo: the companion does not forward grok's stderr on success

# a main repo plus a linked worktree (its .git is a file; objects and refs live in the main repo)
git init -q $T/repo && git -C $T/repo -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git -C $T/repo worktree add -q $T/wt -b side
HEAD_MAIN=$(git -C $T/repo rev-parse HEAD)

print "== sandbox (macOS)"
if [[ $(uname) == Darwin ]]; then
  OUT=$(cd $T/wt && FAKE_MODE=write node $C task --read-only --fresh "review" 2>$T/err1); RC=$?
  ERR=$(cat $T/err1)
  check "a read-only task runs in the sandbox" 'sandbox denies writes under' "$ERR"
  check "…covering the git common dir of a worktree" "$T/repo/.git" "${ERR:A}"
  check "a git commit from the worktree is denied" 'commit=denied' "$(cat $T/fake.log)"
  check "an interpreter write is denied" 'py=denied' "$(cat $T/fake.log)"
  check "…and nothing was written" "no" "$([[ -e $T/wt/py.txt ]] && echo yes || echo no)"
  check "branch side did not move" "$HEAD_MAIN" "$(git -C $T/repo rev-parse side)"
  check "a finished answer exits 0" "0" "$RC"
  check "stdout is the answer text, verbatim" $'review body\nVERDICT: SHIP' "$OUT"
  check "the real model is logged" 'model=grok-fake' "$ERR"
  check "reviews default to grok-4.7, not grok's own default" 'model=grok-4.7' "$ERR"
  rm -f $T/fake.log; OUT=$(cd $T/wt && FAKE_MODE=write GROK_COMPANION_NO_SANDBOX=1 node $C task --read-only --fresh "review" 2>$T/err2)
  check "control: without the sandbox the fake's commit lands (the hole the sandbox closes)" 'commit=ok' "$(cat $T/fake.log)"
  rm -f $T/wt/py.txt
  # a workspace gate lane starts in the merged workspace: a plain directory holding one worktree per repo
  mkdir -p $T/ws && git -C $T/repo worktree add -q $T/ws/api -b ws-api
  HEAD_WS=$(git -C $T/repo rev-parse ws-api)
  rm -f $T/fake.log; OUT=$(cd $T/ws && FAKE_MODE=write node $C task --read-only --fresh "review" 2>$T/err3); RC=$?
  check "a read-only task started in a non-git workspace dir runs in the sandbox" 'sandbox denies writes under' "$(cat $T/err3)"
  check "…an interpreter write there is denied" 'py=denied' "$(cat $T/fake.log)"
  check "…nothing was written in the workspace" "no" "$([[ -e $T/ws/py.txt ]] && echo yes || echo no)"
  check "…the repo worktree under it is untouched (its branch did not move)" "$HEAD_WS" "$(git -C $T/repo rev-parse ws-api)"
  check "…and it exits 0 with the answer" "0" "$RC"
else
  print "SKIP: sandbox-exec is macOS only"
fi

print "== unfinished turns fail loudly"
cd $T/repo
FAKE_MODE=cancelled node $C task --read-only --fresh "review" >$T/out3 2>$T/err3; RC=$?
check "a cancelled turn exits non-zero" "3" "$RC"
check "…naming the stop reason" 'stopReason=cancelled, not end_turn' "$(cat $T/err3)"
check "…and the refused permission" 'permission required: run_terminal_command' "$(cat $T/err3)"
check "…keeping the partial text for the record" 'I will read the files next.' "$(cat $T/out3)"
FAKE_MODE=silent node $C task --read-only --fresh "review" >/dev/null 2>$T/err4; RC=$?
check "no JSON result (prompt never answered) exits non-zero" "3" "$RC"
check "…saying the prompt was never answered" 'without a JSON result' "$(cat $T/err4)"
FAKE_MODE=blank node $C task --read-only --fresh "review" >/dev/null 2>$T/err5; RC=$?
check "an empty answer exits non-zero" "3" "$RC"
check "…saying so" 'empty answer' "$(cat $T/err5)"

print "== idle heartbeat (--idle-timeout-sec)"
zmodload zsh/datetime
cat > $T/bin/codex <<'CEOF'
#!/bin/sh
# the read-only profile preflight (`codex sandbox ... -- true`) answers at once; only the lane's own run hangs
[ "$1" = sandbox ] && exit 0
cat >/dev/null
sleep 30
CEOF
chmod +x $T/bin/codex
# the three runs that wait out an idle limit go side by side (each its own CLI process); every one is timed on its own.
# The fakes hang for 30 s, so a run that takes under 25 s was stopped by the heartbeat, with load to spare.
timed() { local t0=$EPOCHREALTIME; "$@"; print $? > $T/rc.$TAG; print $((EPOCHREALTIME - t0)) > $T/sec.$TAG; }
TAG=hang   timed env FAKE_MODE=hang GROK_PLUGIN_STATE_DIR=$T/state-hang COMPANION_NO_SANDBOX=1 GROK_COMPANION_NO_SANDBOX=1 node $C task --read-only --fresh --idle-timeout-sec 2 "review" >/dev/null 2>$T/err6 &
# a CLI that prints every 0.1 s for 4 s is not stopped by a 3 s idle limit: it is the silence that counts, not the run time
# (a pause of 2.9 s, 29 times the cadence, would be needed to stop it)
TAG=chatty timed env FAKE_MODE=chatty GROK_PLUGIN_STATE_DIR=$T/state-chatty COMPANION_NO_SANDBOX=1 GROK_COMPANION_NO_SANDBOX=1 node $C task --read-only --fresh --idle-timeout-sec 3 "review" >$T/out7 2>$T/err7 &
( cd $T/wt && TAG=codex timed env CODEX_BIN=$T/bin/codex node $TD/../companions/codex/2.1.0/scripts/codex-companion.mjs task --read-only --idle-timeout-sec 2 "review" >/dev/null 2>$T/err9 ) &
FAKE_MODE=hang COMPANION_NO_SANDBOX=1 GROK_COMPANION_NO_SANDBOX=1 node $C task --read-only --fresh --idle-timeout-sec -1 "review" >/dev/null 2>$T/err8; RC=$?
check "a negative idle timeout is refused" 'non-negative number' "$(cat $T/err8)"
wait
check "a silent CLI is stopped by the idle heartbeat" 'idle heartbeat' "$(cat $T/err6)"
check "…well before the wall-clock timeout" 'yes' "$( (( $(<$T/sec.hang) < 25 )) && print yes || print no)"
check "…and the lane fails (non-zero exit)" 'nonzero' "$( (( $(<$T/rc.hang) != 0 )) && print nonzero || print zero)"
check "a CLI that keeps printing is not stopped (4s run, 3s idle limit)" '0' "$(<$T/rc.chatty)"
check "…its answer comes through" 'VERDICT: SHIP' "$(<$T/out7)"
check "codex companion: a silent CLI is stopped by the idle heartbeat" 'idle heartbeat' "$(cat $T/err9)"
check "…quickly" 'yes' "$( (( $(<$T/sec.codex) < 25 )) && print yes || print no)"

print "== codex companion: CODEX_COMPANION_MODEL is passed and logged (spec-workflow light path)"
cat > $T/bin/codex-args <<CEOF
#!/bin/sh
printf '%s\n' "\$@" > $T/codex-args.txt
cat >/dev/null
CEOF
chmod +x $T/bin/codex-args
(cd $T/wt && unset CODEX_COMPANION_MODEL && CODEX_BIN=$T/bin/codex-args node $TD/../companions/codex/2.1.0/scripts/codex-companion.mjs task --read-only "review" >/dev/null 2>&1)
check "the default Codex model reaches the CLI" 'gpt-6.2-sol' "$(grep -A1 -x -- '--model' $T/codex-args.txt)"
(cd $T/wt && CODEX_COMPANION_MODEL=gpt-test CODEX_BIN=$T/bin/codex-args node $TD/../companions/codex/2.1.0/scripts/codex-companion.mjs task --read-only "review" >/dev/null 2>$T/err10)
check "the env model reaches codex as --model" 'yes' "$(grep -A1 -x -- '--model' $T/codex-args.txt | grep -qx gpt-test && print yes || print no)"
check "the banner logs the model actually used, not 'default'" 'model=gpt-test' "$(head -1 $T/err10)"

print "== claude companion: a failed CLI's JSON error result reaches stderr"
cat > $T/bin/claude-err <<'CEOF'
#!/bin/sh
cat >/dev/null
printf '%s\n' '{"type":"result","is_error":true,"result":"model not found: bogus-model","session_id":"s1"}'
exit 1
CEOF
chmod +x $T/bin/claude-err
(cd $T/wt && CLAUDE_BIN=$T/bin/claude-err CLAUDE_PLUGIN_STATE_DIR=$T/state-claude node $TD/../companions/claude/2.1.0/scripts/claude-companion.mjs task --read-only --fresh "review" >/dev/null 2>$T/err11); RC=$?
check "claude companion: the CLI's error text is kept" 'model not found: bogus-model' "$(cat $T/err11)"
check "…and the exit code" '1' "$RC"

print "== claude companion: no lane inherits the caller's advisorModel"
cat > $T/bin/claude-args <<CEOF
#!/bin/sh
printf '%s\n' "\$@" > $T/claude-args.txt
cat >/dev/null
printf '%s\n' '{"type":"result","result":"done","session_id":"s1"}'
CEOF
chmod +x $T/bin/claude-args
# every Claude lane carries the PreToolUse hook that refuses a test-suite command (operator rule, 2026-12-03)
NO_TEST_HOOK="$(node -e 'import(require("node:fs").realpathSync(process.argv[1])).then((m) => process.stdout.write(m.NO_TEST_RUN_HOOK))' $TD/../companions/_shared/no-test-run.mjs)"
NO_TEST_HOOK_JSON='{"matcher":"Bash","hooks":[{"type":"command","command":"'$NO_TEST_HOOK'"}]}'
(cd $T/wt && unset CLAUDE_COMPANION_MODEL && CLAUDE_BIN=$T/bin/claude-args CLAUDE_PLUGIN_STATE_DIR=$T/state-claude node $TD/../companions/claude/2.1.0/scripts/claude-companion.mjs task --read-only --fresh "review" >/dev/null 2>&1)
check "the default Claude model reaches the CLI" 'claude-sonnet-5-5' "$(grep -A1 -x -- '--model' $T/claude-args.txt)"
check "every Claude lane carries the hook that refuses test-suite commands" '1' "$(grep -A1 -x -- '--settings' $T/claude-args.txt | grep -c 'no-test-run.mjs')"
for mode in --read-only --full-access ""; do
  rm -f $T/claude-args.txt
  (cd $T/wt && CLAUDE_BIN=$T/bin/claude-args CLAUDE_PLUGIN_STATE_DIR=$T/state-claude node $TD/../companions/claude/2.1.0/scripts/claude-companion.mjs task ${mode:+$mode} --fresh "work" >/dev/null 2>&1)
  check "claude companion ${mode:-default (write)}: advisorModel is turned off" '{"advisorModel":"","hooks":{"PreToolUse":['$NO_TEST_HOOK_JSON']}}' "$(grep -A1 -x -- '--settings' $T/claude-args.txt)"
done
(cd $T/wt && CLAUDE_BIN=$T/bin/claude-args CLAUDE_PLUGIN_STATE_DIR=$T/state-claude node $TD/../companions/claude/2.1.0/scripts/claude-companion.mjs task --full-access --advisor-model adv-test --fresh "work" >/dev/null 2>$T/err12)
check "claude companion: --advisor-model opts a write task in" '{"advisorModel":"adv-test","hooks":{"PreToolUse":['$NO_TEST_HOOK_JSON']}}' "$(grep -A1 -x -- '--settings' $T/claude-args.txt)"
check "…and the banner names it" 'advisor=adv-test' "$(head -1 $T/err12)"
(cd $T/wt && CLAUDE_BIN=$T/bin/claude-args CLAUDE_PLUGIN_STATE_DIR=$T/state-claude node $TD/../companions/claude/2.1.0/scripts/claude-companion.mjs task --read-only --advisor-model adv-test --fresh "review" >/dev/null 2>&1)
check "claude companion: a read-only review never gets the advisor" '{"advisorModel":"","hooks":{"PreToolUse":['$NO_TEST_HOOK_JSON']}}' "$(grep -A1 -x -- '--settings' $T/claude-args.txt)"

print "$pass passed, $fail failed"
(( fail == 0 ))
