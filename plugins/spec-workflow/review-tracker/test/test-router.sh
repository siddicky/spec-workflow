#!/usr/bin/env zsh
# router.mjs: the LLM routing reply is turned into jev.scoreRouting's shape, and a malformed reply is refused.
# No network: only toScores (pure) and the fake/jev switch are exercised.
emulate -L zsh
TD=${0:A:h}
NODE=${NODE:-$(command -v node)}
R=$TD/../server/router.mjs
pass=0 fail=0
checkeq() { if [[ "$3" == "$2" ]]; then print "PASS: $1"; ((pass++)); else print "FAIL: $1\n  want: $2\n  got:  $3"; ((fail++)); fi }
run() { "$NODE" --input-type=module -e "import { toScores } from '$R'; try { console.log(JSON.stringify(($1)())); } catch (e) { console.log('ERR ' + e.message); }"; }

checkeq "scores map by index; unlisted pairs are 0; a pair is read in either order" \
  '{"ready":[0.9,0.1,1],"done":[0,0.5,0],"conflict":{"0_1":0,"0_2":0.7,"1_2":0},"reasons":["a","b","c"]}' \
  "$(run '() => toScores({ candidates: [{index:2,ready:1.4,done:0,reason:"c"},{index:0,ready:0.9,done:0,reason:"a"},{index:1,ready:0.1,done:0.5,reason:"b"}], conflicts: [{a:2,b:0,p:0.7,reason:"x"}] }, 3)')"
checkeq "a missing candidate is refused" "ERR router did not score candidate(s) 1" \
  "$(run '() => toScores({ candidates: [{index:0,ready:1,done:0,reason:""}], conflicts: [] }, 2)')"
checkeq "a candidate scored twice is refused" "ERR router scored candidate 0 twice" \
  "$(run '() => toScores({ candidates: [{index:0,ready:1,done:0,reason:""},{index:0,ready:0,done:0,reason:""}], conflicts: [] }, 1)')"
checkeq "an unknown index is refused" "ERR router scored an unknown candidate index 5" \
  "$(run '() => toScores({ candidates: [{index:5,ready:1,done:0,reason:""}], conflicts: [] }, 1)')"
checkeq "a self-pair or out-of-range pair is ignored" '{"0_1":0}' \
  "$(run '() => toScores({ candidates: [{index:0,ready:1,done:0,reason:""},{index:1,ready:1,done:0,reason:""}], conflicts: [{a:1,b:1,p:0.9},{a:0,b:7,p:0.9}] }, 2).conflict')"
checkeq "REVIEW_TRACKER_JEV_FAKE=1 routes through Jev's fake (no key, no network)" "0.9" \
  "$(REVIEW_TRACKER_JEV_FAKE=1 REVIEW_TRACKER_ROUTER_KEY= "$NODE" --input-type=module -e "import { scoreRouting } from '$R'; const r = await scoreRouting({ candidates: [{ task_id: 'T-1', title: 't' }], done_tasks: [] }); console.log(r.ready[0]);")"
print "\n$pass passed, $fail failed"
((fail == 0))
