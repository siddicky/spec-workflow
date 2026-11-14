#!/bin/zsh
# Self-test of the red-first validation kit (validation/red-first): no model call, no tracker server. The fixture
# maker, the plan it ships (parsed by the real plan parser), the held-out cases, the mutants and the scorer, run
# against the kit's own correct and wrong reference implementations.
# Usage: zsh test-validation-kit.sh      (wipes /tmp/rt-kit)
set -u
TD=${RT_TD:-${0:A:h}}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
KIT=$TD/../validation/red-first
T=$(cd /tmp && pwd -P)/rt-kit
rm -rf $T && mkdir -p $T
pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:900}"; fi }

print "== the fixture and its plan =="
sh $KIT/make-fixture.sh $T/fx >/dev/null
check "the fixture is one commit on main" "1 main" "$(git -C $T/fx rev-list --count HEAD) $(git -C $T/fx symbolic-ref --short HEAD)"
check "a second fixture in the same place is refused" "already exists" "$(sh $KIT/make-fixture.sh $T/fx 2>&1)"
PV=$("$NODE" $TD/../../skills/spec-flow/scripts/preview_plan.mjs $T/fx/.claude/specs/intervals.plan.md)
check "the plan parses without a problem" '[]' "$(print -r -- "$PV" | jq -c '.problems')"
check "both tasks carry their pins" "T-1:5 T-2:2" "$(print -r -- "$PV" | jq -r '[.tasks[]|"\(.id):\(.pins|length)"]|join(" ")')"
check "the test runner resolves" 'node --test {files}' "$(print -r -- "$PV" | jq -r '.test_runner')"
check "the stub fails the held-out cases" '"passed":1,' "$("$NODE" $KIT/hidden/run-hidden.mjs $T/fx/src/intervals.mjs)"

print "== the held-out cases and the mutants =="
check "the reference implementation passes every held-out case" '"failed":[]' "$("$NODE" $KIT/hidden/run-hidden.mjs $KIT/reference/intervals.good.mjs)"
MUT=$(cd $KIT && "$NODE" --input-type=module -e "
import fs from 'node:fs'; import { execFileSync } from 'node:child_process'; import { mutantSources } from './mutants.mjs';
let alive = [];
for (const m of mutantSources()) { fs.writeFileSync('$T/m.mjs', m.source); const r = JSON.parse(execFileSync(process.execPath, ['hidden/run-hidden.mjs', '$T/m.mjs'], { encoding: 'utf8' })); if (r.passed === r.total) alive.push(m.id); }
console.log(mutantSources().length + ' mutants, uncaught: ' + (alive.join(',') || 'none'));" 2>&1)
check "every mutant applies and is wrong by the held-out cases" "14 mutants, uncaught: none" "$MUT"

print "== the scorer =="
for v in good wrong; do
  git -C $T/fx checkout -q -B $v main; mkdir -p $T/fx/test
  cp $KIT/reference/intervals.$v.mjs $T/fx/src/intervals.mjs; cp $KIT/reference/intervals.test.mjs $T/fx/test/
  git -C $T/fx add -A; git -C $T/fx commit -qm $v
done
print '{"run_id":"i-x","red_first":true,"outcome":"complete","wave":2,"tasks":[{"status":"done"},{"status":"done"}],"lanes":[{"iterations":2,"red_iterations":1,"red":{"review":"WEAK","weak_pins":[{"id":"P-1.2"}],"disputes":[{"pin":"P-1.1"}]},"history":[{"exit":"red-test-changed"},{"exit":0}]}]}' > $T/tracker.json
G=$("$NODE" $KIT/score.mjs --repo $T/fx --ref good --mode red --tracker $T/tracker.json --cost-usd 1.5 --out $T/good.json)
check "the correct implementation passes every held-out case" '"functional_generalization": 1,' "$G"
check "…its small test file kills some mutants and not others" "8 of 14" "$(print -r -- "$G" | jq -r '"\(.mutants_killed) of \(.mutants_total)"')"
check "…the survivors are named" "M-11: subtract does not normalize the cut" "$(print -r -- "$G" | jq -r '.mutants_survived|join("; ")')"
check "…the tracker's red facts are read" '1 1 1 1' "$(print -r -- "$G" | jq -r '.run|"\(.red_iterations) \(.red_reviews_weak) \(.disputes) \(.integrity_failures)"')"
check "…an integrity failure in the run makes the completion invalid" 'false' "$(print -r -- "$G" | jq -r '.valid_completion')"
check "…and the result is written to --out" '"cost_usd": 1.5' "$(cat $T/good.json)"
check "without a tracker the correct implementation is a valid completion" 'true' "$("$NODE" $KIT/score.mjs --repo $T/fx --ref good --mode green | jq -r '.valid_completion')"
W=$("$NODE" $KIT/score.mjs --repo $T/fx --ref wrong --mode green)
check "the wrong implementation fails held-out cases" "33 of 43" "$(print -r -- "$W" | jq -r '"\(.hidden_checks_passed) of \(.hidden_checks_total)"')"
check "…its tests do not pass on its own code, so no sensitivity is reported" 'false null' "$(print -r -- "$W" | jq -r '"\(.own_tests_pass) \(.test_sensitivity)"')"
check "…it is not a valid completion" 'false' "$(print -r -- "$W" | jq -r '.valid_completion')"
check "scoring leaves the fixture repo untouched" "" "$(git -C $T/fx status --porcelain)"
check "an unknown ref is refused" "is not a commit" "$("$NODE" $KIT/score.mjs --repo $T/fx --ref nope --mode green 2>&1)"

print "\n$pass passed, $fail failed"
(( fail == 0 ))
