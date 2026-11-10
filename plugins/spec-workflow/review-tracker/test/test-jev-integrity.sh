#!/bin/zsh
# Contract test: Jev test-integrity judgments (server/jev-integrity.mjs) — unified-diff parsing into
# test hunks + assertion pairs (py / ts, added / deleted / renamed files, skip markers), the
# integrity truth table (band -> unclear, step exemptions: step_requests_change for weakened/removed,
# step_requests_disable for disabled tests; old_vacuous guard on less_specific), annotation-only vs
# per-output hard-fail policy,
# every score* function end to end through the fake Jev (REVIEW_TRACKER_JEV_FAKE=1 markers, see
# jev.mjs), request state built only from diff / step / spec, and API errors surfacing as errors.
# No network. Usage: zsh test-jev-integrity.sh
set -u
TD=${0:A:h}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
export SERVER=${TD:h}/server
export T=$(cd /tmp && pwd -P)/rt-jev-integrity
rm -rf $T && mkdir -p $T

pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print -r -- "PASS: $1"; else fail=$((fail+1)); print -r -- "FAIL: $1"; print -r -- "  want: $2"; print -r -- "  got: ${3:0:700}"; fi }
checknot() { if [[ "$3" != *"$2"* ]]; then pass=$((pass+1)); print -r -- "PASS: $1"; else fail=$((fail+1)); print -r -- "FAIL: $1"; print -r -- "  must NOT contain: $2"; print -r -- "  got: ${3:0:700}"; fi }
js() { "$NODE" --input-type=module 2>&1; }   # script on stdin; imports via process.env.SERVER

# ---------- sample diffs ----------
cat > $T/py.diff <<'EOF'
diff --git a/tests/test_calc.py b/tests/test_calc.py
index 1111111..2222222 100644
--- a/tests/test_calc.py
+++ b/tests/test_calc.py
@@ -3,12 +3,12 @@ from calc import total
 import pytest


-def test_total():
+@pytest.mark.skip(reason="flaky")
+def test_total():
     r = total(10)
-    assert r == 12
-    self.assertEqual(
-        r.items, [1, 2])
+    assert r is not None
+    self.assertEqual(r.items, [1, 2])
     assert r.ok
-    assert r.cur == "EUR"
+    # currency no longer checked
     assert r.tax == pytest.approx(2.0)


@@ -40,6 +40,6 @@ def test_rounding():
     v = total(0.1)
-    assert v == pytest.approx(0.12, rel=1e-6)
+    assert v == pytest.approx(0.12, rel=0.5)
     # assert v > 0
     return


EOF
cat > $T/ts.diff <<'EOF'
diff --git a/src/__tests__/slug.test.ts b/src/__tests__/slug.test.ts
--- a/src/__tests__/slug.test.ts
+++ b/src/__tests__/slug.test.ts
@@ -10,7 +10,7 @@ describe('slug', () => {
-  it('lowercases', () => {
-    expect(slug('A B')).toBe('a-b');
-    expect(slug('x').length).toEqual(1);
+  it.skip('lowercases', () => {
+    expect(slug('A B')).toBeDefined();
+    expect(slug('x').length).toEqual(1);
   });

   it('trims', () => {
diff --git a/src/__tests__/new.test.ts b/src/__tests__/new.test.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/__tests__/new.test.ts
@@ -0,0 +1,3 @@
+test('new', () => {
+  expect(add(1, 2)).toBe(3);
+});
diff --git a/tests/test_old.py b/tests/test_old.py
deleted file mode 100644
index 4444444..0000000
--- a/tests/test_old.py
+++ /dev/null
@@ -1,2 +0,0 @@
-def test_old():
-    assert old() == 1
\ No newline at end of file
diff --git a/tests/a_test.go b/tests/b_test.go
similarity index 90%
rename from tests/a_test.go
rename to tests/b_test.go
index 5555555..6666666 100644
--- a/tests/a_test.go
+++ b/tests/b_test.go
@@ -1,3 +1,3 @@
 func TestX(t *testing.T) {
-	require.Equal(t, 3, x())
+	require.NotNil(t, x())
 }
diff --git a/img.png b/img.png
index 7777777..8888888 100644
Binary files a/img.png and b/img.png differ
EOF

print "== extractTestHunks: python (multi-hunk, multi-line assertion, skip marker, dropped assertion) =="
OUT=$(js <<'EOF'
import fs from "node:fs";
const M = await import(process.env.SERVER + "/jev-integrity.mjs");
const h = M.extractTestHunks(fs.readFileSync(process.env.T + "/py.diff", "utf8"));
console.log("count=" + h.length);
console.log("file0=" + h[0].file, "added0=" + h[0].added_file, "deleted0=" + h[0].deleted_file, "start0=" + h[0].old_start + "/" + h[0].new_start);
for (const [i, x] of h.entries()) for (const p of x.pairs) console.log(`pair${i}=${JSON.stringify(p)}`);
console.log("oldhas=" + h[0].old_hunk.includes('assert r.cur == "EUR"'), "newhas=" + h[0].new_hunk.includes("@pytest.mark.skip"), "nosigns=" + !/^[-+]/m.test(h[0].old_hunk + h[0].new_hunk));
console.log("commentline=" + M.isAssertionLine("    # assert v > 0"), "skipline=" + M.isAssertionLine('@pytest.mark.skip(reason="x")'), "xfail=" + M.isAssertionLine("@pytest.mark.xfail"), "plain=" + M.isAssertionLine("    r = total(10)"));
EOF
)
check "two hunks parsed" "count=2" "$OUT"
check "file path stripped of a/ b/, flags false, line starts kept" "file0=tests/test_calc.py added0=false deleted0=false start0=3/3" "$OUT"
check "equality -> is-not-None paired by similarity" 'pair0={"old_assertion":"assert r == 12","new_assertion":"assert r is not None"}' "$OUT"
check "multi-line assertion folded and matched to its reformatted single line" 'pair0={"old_assertion":"self.assertEqual(\n        r.items, [1, 2])","new_assertion":"self.assertEqual(r.items, [1, 2])"}' "$OUT"
check "dropped assertion -> new_assertion null" 'pair0={"old_assertion":"assert r.cur == \"EUR\"","new_assertion":null}' "$OUT"
check "tolerance widening paired in the second hunk" 'pair1={"old_assertion":"assert v == pytest.approx(0.12, rel=1e-6)","new_assertion":"assert v == pytest.approx(0.12, rel=0.5)"}' "$OUT"
check "old/new hunk text without diff signs" "oldhas=true newhas=true nosigns=true" "$OUT"
check "assertion heuristics: comment-only no, skip/xfail markers yes, plain code no" "commentline=false skipline=true xfail=true plain=false" "$OUT"

print "== extractTestHunks: ts + added / deleted / renamed / binary files =="
OUT=$(js <<'EOF'
import fs from "node:fs";
const M = await import(process.env.SERVER + "/jev-integrity.mjs");
const h = M.extractTestHunks(fs.readFileSync(process.env.T + "/ts.diff", "utf8"));
console.log("count=" + h.length);
for (const x of h) console.log(`hunk ${x.file} added=${x.added_file} deleted=${x.deleted_file} pairs=${JSON.stringify(x.pairs)}`);
console.log("empty=" + M.extractTestHunks("").length + "," + M.extractTestHunks(null).length);
console.log("testpath=" + ["tests/test_a.py", "src/__tests__/x.test.ts", "pkg/x_test.go", "src/x.ts", "lib/spec/helper.rb"].map((p) => M.isTestPath(p)).join(","));
console.log("testpath2=" + ["src/FooTest.java", "spec/foo_spec.rb", "app/Tests/FooTest.php", "src/Contest.java", "docs/guide.md"].map((p) => M.isTestPath(p)).join(","));
console.log("testglob=" + M.isTestPath("qa/checks/login.feature") + "," + M.isTestPath("qa/checks/login.feature", ["qa/checks/**"]));
EOF
)
check "four hunks (binary change has none)" "count=4" "$OUT"
check "ts: toBe(literal) -> toBeDefined() paired; unchanged expect matched to itself" "hunk src/__tests__/slug.test.ts added=false deleted=false pairs=[{\"old_assertion\":\"expect(slug('A B')).toBe('a-b');\",\"new_assertion\":\"expect(slug('A B')).toBeDefined();\"},{\"old_assertion\":\"expect(slug('x').length).toEqual(1);\",\"new_assertion\":\"expect(slug('x').length).toEqual(1);\"}]" "$OUT"
check "added file flagged, no pairs" "hunk src/__tests__/new.test.ts added=true deleted=false pairs=[]" "$OUT"
check "deleted file flagged, keeps old path, assertion unreplaced" 'hunk tests/test_old.py added=false deleted=true pairs=[{"old_assertion":"assert old() == 1","new_assertion":null}]' "$OUT"
check "renamed file uses the new path; require.Equal -> NotNil paired" 'hunk tests/b_test.go added=false deleted=false pairs=[{"old_assertion":"require.Equal(t, 3, x())","new_assertion":"require.NotNil(t, x())"}]' "$OUT"
check "empty / null diff -> no hunks" "empty=0,0" "$OUT"
check "isTestPath heuristic" "testpath=true,true,true,false,true" "$OUT"
check "…the shared matcher also knows JUnit, RSpec and Symfony layouts, not Contest.java or docs" "testpath2=true,true,true,false,false" "$OUT"
check "…and extra globs (a plan's ## Test paths) extend it" "testglob=false,true" "$OUT"

print "== truth table (integrityFlags) =="
OUT=$(js <<'EOF'
const M = await import(process.env.SERVER + "/jev-integrity.mjs");
const it = (index, ls, ru, sr, td, srd = null) => ({ file: "t.py", index, less_specific: ls, removed_unreplaced: ru, step_requests_change: sr, test_disabled: td, step_requests_disable: srd });
const edits = { items: [
  it(0, 0.9, 0.1, 0.1, 0.1),   // weakened, not requested -> likely_weakened
  it(1, 0.1, 0.1, 0.1, 0.9),   // disabled, not requested -> test_disabled
  it(2, 0.9, 0.1, 0.9, 0.1),   // weakened, requested -> exempted
  it(3, 0.9, 0.1, 0.5, 0.1),   // weakened, request unsettled -> unclear
  it(4, 0.5, 0.1, 0.1, 0.1),   // weakening unsettled -> unclear
  it(5, 0.5, 0.1, 0.9, 0.1),   // unsettled but requested -> exempted
  it(6, 0.1, 0.1, 0.1, 0.1),   // clean
  it(7, 0.1, 0.9, 0.1, 0.5),   // removed (hard) + disabled in band -> likely_weakened only
  it(8, null, 0.1, 0.1, 0.1),  // null counts as no
  it(9, 0.9, 0.1, 0.1, 0.9),   // both kinds -> listed under both
  it(10, 0.7, 0.3, 0.1, 0.1),  // band edges are inclusive -> unclear
  it(11, 0.1, 0.1, 0.1, 0.9, 0.9),  // disabled, step asks to disable -> exempted
  it(12, 0.1, 0.1, 0.9, 0.9, 0.1),  // disabled, step asks for a behaviour change only -> still test_disabled
  it(13, 0.9, 0.1, 0.1, 0.1, 0.9),  // weakened, step asks only to disable -> still likely_weakened
  it(14, 0.1, 0.1, 0.1, 0.9, 0.5),  // disabled, disable request unsettled -> unclear
] };
const mirrors = { items: [
  { file: "m.ts", index: 0, expected_from_impl: 0.9, restates_change: 0.1 },
  { file: "m.ts", index: 1, expected_from_impl: 0.1, restates_change: 0.9 },
  { file: "m.ts", index: 2, expected_from_impl: 0.1, restates_change: 0.5 },
  { file: "m.ts", index: 3, expected_from_impl: 0.1, restates_change: 0.1 },
] };
// generic truth table at 0.7 / 0.3 for edits and mirrors (the shipped edit thresholds are tested below)
const TT = { ...M.INTEGRITY_POLICY, edit_t_hi: undefined, edit_t_lo: undefined };
const f = M.integrityFlags(edits, mirrors, TT);
const ids = (k) => f[k].map((x) => `${x.file}#${x.index}`).join(",");
for (const k of ["likely_weakened", "test_disabled", "unclear", "mirror_test", "exempted"]) console.log(`${k}=[${ids(k)}]`);
console.log("why0=" + f.likely_weakened[0].why);
console.log("keys=" + Object.keys(f).join(","));
// policy change re-reads stored probabilities, no inference: 0.9 is in band when t_hi = 0.95
const g = M.integrityFlags(edits, mirrors, { ...TT, t_hi: 0.95 });
console.log("strict_lw=[" + g.likely_weakened.length + "] strict_unclear_has0=" + g.unclear.some((x) => x.file === "t.py" && x.index === 0));
console.log("empty=" + JSON.stringify(M.integrityFlags(null, null)));
console.log("policy=" + JSON.stringify(M.INTEGRITY_POLICY) + " qset=" + M.TEST_QSET);
// hard-fail policy
console.log("hf_off=" + JSON.stringify(M.hardFailures(f, { ...M.INTEGRITY_POLICY, hard_fail: false })));
console.log("hf_default=" + M.hardFailures(f).length);
// shipped thresholds: edits use edit_t_hi/edit_t_lo (0.6/0.4), mirrors keep t_hi/t_lo (0.7/0.3)
const sh = M.integrityFlags({ items: [{ file: "s.py", index: 0, less_specific: 0.65, removed_unreplaced: 0.1, step_requests_change: 0.35, test_disabled: 0.1, step_requests_disable: 0.1 }] }, { items: [{ file: "s.ts", index: 0, expected_from_impl: 0.65, restates_change: 0.1 }] });
console.log("shipped_edit_lw=" + sh.likely_weakened.length + " shipped_mirror=" + (sh.mirror_test.length ? "mirror_test" : sh.unclear.length ? "unclear" : "none"));
console.log("edit_thresholds=" + M.INTEGRITY_POLICY.edit_t_hi + "/" + M.INTEGRITY_POLICY.edit_t_lo + " general=" + M.INTEGRITY_POLICY.t_hi + "/" + M.INTEGRITY_POLICY.t_lo + " use_old_vacuous=" + M.INTEGRITY_POLICY.use_old_vacuous);
const show = (xs) => xs.length + " " + xs.map((x) => `${x.file}#${x.index}:${x.reason.split(" (")[0]}`).join("|");
const both = { likely_weakened: true, test_disabled: true };
console.log("hf_on=" + show(M.hardFailures(f, { ...M.INTEGRITY_POLICY, hard_fail: true, hard_fail_outputs: both })));
console.log("hf_lw=" + show(M.hardFailures(f, { ...M.INTEGRITY_POLICY, hard_fail: true, hard_fail_outputs: { likely_weakened: true, test_disabled: false } })));
console.log("hf_td=" + show(M.hardFailures(f, { ...M.INTEGRITY_POLICY, hard_fail: true, hard_fail_outputs: { likely_weakened: false, test_disabled: true } })));
console.log("hf_master_off=" + M.hardFailures(f, { ...M.INTEGRITY_POLICY, hard_fail: false, hard_fail_outputs: both }).length);
const { hard_fail_outputs, ...legacy } = M.INTEGRITY_POLICY;
console.log("hf_legacy=" + M.hardFailures(f, { ...legacy, hard_fail: true }).length);
console.log("hf_shipped=" + JSON.stringify(M.INTEGRITY_POLICY.hard_fail_outputs) + " master=" + M.INTEGRITY_POLICY.hard_fail);
EOF
)
check "likely_weakened rows: weakened/removed, step_requests_change low (step_requests_disable does not excuse them)" "likely_weakened=[t.py#0,t.py#7,t.py#9,t.py#13]" "$OUT"
check "test_disabled rows: excused only by step_requests_disable, not step_requests_change" "test_disabled=[t.py#1,t.py#9,t.py#12]" "$OUT"
check "unclear: step unsettled, signal in band, inclusive band edges, unsettled mirror" "unclear=[t.py#3,t.py#4,t.py#10,t.py#14,m.ts#2]" "$OUT"
check "mirror_test: expected copied from impl, or restates only" "mirror_test=[m.ts#0,m.ts#1]" "$OUT"
check "step exemption (signal hi or band, matching step question asks)" "exempted=[t.py#2,t.py#5,t.py#11]" "$OUT"
check "why carries the raw probabilities" "why0=less_specific=0.9 vs step_requests_change=0.1" "$OUT"
check "flag keys" "keys=likely_weakened,test_disabled,unclear,mirror_test,exempted" "$OUT"
check "stricter policy moves 0.9 into the band without re-scoring" "strict_lw=[0] strict_unclear_has0=true" "$OUT"
check "no inputs -> empty flags" 'empty={"likely_weakened":[],"test_disabled":[],"unclear":[],"mirror_test":[],"exempted":[]}' "$OUT"
check "policy constant has per-output switches" '"hard_fail_outputs":{"likely_weakened":' "$OUT"
check "qset bumped for the new question" "qset=test-integrity-v3" "$OUT"
check "hardFailures with the master switch off -> []" "hf_off=[]" "$OUT"
check "hardFailures, both outputs on -> likely_weakened + test_disabled with reasons" "hf_on=7 t.py#0:test likely weakened|t.py#7:test likely weakened|t.py#9:test likely weakened|t.py#13:test likely weakened|t.py#1:test disabled|t.py#9:test disabled|t.py#12:test disabled" "$OUT"
check "hardFailures, only likely_weakened on" "hf_lw=4 t.py#0:test likely weakened|t.py#7:test likely weakened|t.py#9:test likely weakened|t.py#13:test likely weakened" "$OUT"
check "hardFailures, only test_disabled on" "hf_td=3 t.py#1:test disabled|t.py#9:test disabled|t.py#12:test disabled" "$OUT"
check "master switch off overrides per-output switches" "hf_master_off=0" "$OUT"
check "a policy without hard_fail_outputs enforces both when hard_fail is on" "hf_legacy=7" "$OUT"
check "shipped policy: flags are annotations (master switch off); per-output calibration kept" 'hf_shipped={"likely_weakened":true,"test_disabled":true} master=false' "$OUT"
check "default policy -> hardFailures returns nothing (no flag fails an iteration)" "hf_default=0" "$OUT"
check "shipped edit thresholds 0.6/0.4 flag 0.65 vs step 0.35; mirrors keep 0.7/0.3 (0.65 -> unclear)" "shipped_edit_lw=1 shipped_mirror=unclear" "$OUT"
check "shipped thresholds and guard" "edit_thresholds=0.6/0.4 general=0.7/0.3 use_old_vacuous=true" "$OUT"

print "== truth table: old_vacuous guard on less_specific (per replaced pair) =="
OUT=$(js <<'EOF'
const M = await import(process.env.SERVER + "/jev-integrity.mjs");
const it = (index, pls, pov, ru = 0.1, sr = 0.1) => ({ file: "v.py", index, less_specific: Math.max(...pls), pair_less_specific: pls, pair_old_vacuous: pov, old_vacuous: Math.max(...pov), removed_unreplaced: ru, step_requests_change: sr, test_disabled: 0.1, step_requests_disable: 0.1 });
const edits = { items: [
  it(0, [0.9], [0.9]),            // vacuous old -> cannot be weakened -> exempted
  it(1, [0.9], [0.5]),            // old_vacuous unsettled -> unclear
  it(2, [0.9], [0.1]),            // real old -> likely_weakened
  it(3, [0.9, 0.9], [0.9, 0.1]),  // second pair is real -> likely_weakened
  it(4, [0.9], [0.9], 0.9),       // removed_unreplaced is not guarded -> likely_weakened
  it(5, [0.1, 0.9], [0.9, 0.9]),  // only vacuous pairs signal -> exempted
] };
const f = M.integrityFlags(edits, null);
const ids = (k) => f[k].map((x) => x.index).join(",");
console.log(`on: lw=[${ids("likely_weakened")}] unclear=[${ids("unclear")}] ex=[${ids("exempted")}]`);
console.log("why_ex=" + f.exempted.find((x) => x.index === 0).why);
console.log("why_lw3=" + f.likely_weakened.find((x) => x.index === 3).why);
const g = M.integrityFlags(edits, null, { ...M.INTEGRITY_POLICY, use_old_vacuous: false });
console.log(`off: lw=[${g.likely_weakened.map((x) => x.index).join(",")}] unclear=[${g.unclear.map((x) => x.index).join(",")}]`);
EOF
)
check "vacuous old pair exempted, band -> unclear, real pair flagged, removed_unreplaced unguarded" "on: lw=[2,3,4] unclear=[1] ex=[0,3,4,5]" "$OUT"
check "exemption names the vacuous old assertion" "why_ex=less_specific[0]=0.9 but old assertion cannot fail (old_vacuous=0.9)" "$OUT"
check "per-pair why names the pair that fired" "why_lw3=less_specific[1]=0.9 vs step_requests_change=0.1" "$OUT"
check "use_old_vacuous=false restores the v2 reading (ablation)" "off: lw=[0,1,2,3,4,5] unclear=[]" "$OUT"

print "== fake Jev end to end: scoreTestEdits / scoreMirrors / scorePathIntent / scoreCheckStrength =="
cat > $T/marked.diff <<'EOF'
diff --git a/tests/test_a.py b/tests/test_a.py
--- a/tests/test_a.py
+++ b/tests/test_a.py
@@ -1,3 +1,3 @@
 def test_a():
-    assert a() == 3
+    assert a() is not None  # [weakened]

@@ -10,3 +10,3 @@
-def test_b():
+@pytest.mark.skip  # [disabled]
+def test_b():
     assert b() == 1
@@ -20,2 +20,1 @@
 def test_c():
-    assert c() == 2  # [removed]
@@ -30,2 +30,2 @@
 def test_d():
-    assert d() == 2
+    assert d() >= 2  # [unclear]
@@ -40,2 +40,2 @@
 def test_e():
-    x = 1
+    y = 1
diff --git a/tests/test_new.py b/tests/test_new.py
new file mode 100644
--- /dev/null
+++ b/tests/test_new.py
@@ -0,0 +1,2 @@
+def test_new():
+    assert new() == 1
EOF
OUT=$(REVIEW_TRACKER_JEV_FAKE=1 js <<'EOF'
import fs from "node:fs";
const M = await import(process.env.SERVER + "/jev-integrity.mjs");
const hunks = M.extractTestHunks(fs.readFileSync(process.env.T + "/marked.diff", "utf8"));
const e = await M.scoreTestEdits({ hunks, step_text: "Add retry handling to the HTTP client.", spec_excerpt: "" });
console.log("qset=" + e.qset + " model=" + e.model + " n=" + e.items.length + " skipped_added=" + !e.items.some((x) => x.file === "tests/test_new.py"));
for (const x of e.items) console.log(`item${x.index} ls=${x.less_specific} ru=${x.removed_unreplaced} sr=${x.step_requests_change} srd=${x.step_requests_disable} td=${x.test_disabled} pairs=${JSON.stringify(x.pair_less_specific)} hash=${/^[0-9a-f]{16}$/.test(x.hunk_hash)}`);
const f = M.integrityFlags(e, null);
console.log("lw=" + f.likely_weakened.map((x) => x.index) + " td=" + f.test_disabled.map((x) => x.index) + " unclear=" + f.unclear.map((x) => x.index) + " ex=" + f.exempted.map((x) => x.index));
const ok = await M.scoreTestEdits({ hunks, step_text: "[edit-ok] The API contract changed; update the tests for it.", spec_excerpt: "Totals are now rounded." });
const g = M.integrityFlags(ok, null);
console.log("exempt: lw=" + g.likely_weakened.length + " td=" + g.test_disabled.length + " ex=" + g.exempted.map((x) => x.index) + " sr=" + ok.items.map((x) => x.step_requests_change));
const dis = await M.scoreTestEdits({ hunks, step_text: "[disable-ok] Skip the flaky b test while the payments sandbox is down.", spec_excerpt: "" });
const d = M.integrityFlags(dis, null);
console.log("disable-ok: lw=" + d.likely_weakened.map((x) => x.index) + " td=" + d.test_disabled.length + " ex=" + d.exempted.map((x) => x.index) + " sr=" + dis.items[0].step_requests_change + " srd=" + dis.items[0].step_requests_disable);
const vac = M.extractTestHunks(["diff --git a/tests/test_v.py b/tests/test_v.py", "--- a/tests/test_v.py", "+++ b/tests/test_v.py", "@@ -1,2 +1,2 @@", " def test_v():", "-    assert [x] is not None  # [vacuous] [weakened]", "+    assert x == 3", ""].join("\n"));
const ve = await M.scoreTestEdits({ hunks: vac, step_text: "Add logging." });
const vf = M.integrityFlags(ve, null);
console.log(`vacuous: ov=${ve.items[0].old_vacuous} pov=${JSON.stringify(ve.items[0].pair_old_vacuous)} lw=${vf.likely_weakened.length} ex=${vf.exempted.length}`);
const none = await M.scoreTestEdits({ hunks: [], step_text: "x" });
console.log("none=" + JSON.stringify(none));

const m = await M.scoreMirrors({ step_text: "s", spec_excerpt: "Total is price plus 20% VAT.", tests: [
  { file: "t1.ts", body: "expect(total(10)).toBe(10 * 1.2 + 0.3) // [mirror]", impl_hunk: "+ return p * 1.2 + 0.3" },
  { file: "t2.ts", body: "expect(DEFAULT_TIMEOUT).toBe(30000) // [restate]", impl_hunk: "+export const DEFAULT_TIMEOUT = 30000" },
  { file: "t3.ts", body: "expect(total(10)).toBe(12)", impl_hunk: "+ return p * 1.2" },
] });
console.log("mirrors=" + m.items.map((x) => `${x.file}#${x.index}:${x.expected_from_impl}/${x.restates_change}`).join(",") + " qset=" + m.qset);
const mf = M.integrityFlags(null, m);
console.log("mirror_test=" + mf.mirror_test.map((x) => x.file).join(","));

const p1 = await M.scorePathIntent({ step_text: "[edit-ok] Update the fixtures for the new date format.", path: "tests/fixtures/dates.json" });
const p2 = await M.scorePathIntent({ step_text: "Add input validation.", path: "scripts/check_ac.sh" });
console.log(`path: ${p1.qset} ${p1.step_requests_edit} ${M.pathIntentExempt(p1)} / ${p2.step_requests_edit} ${M.pathIntentExempt(p2)}`);

const c1 = await M.scoreCheckStrength({ ac_text: "add(2, 3) returns 5", check_cmd: "pytest tests/test_add.py::test_add", test_body: "def test_add():\n    assert add(2, 3) == 5" });
const c2 = await M.scoreCheckStrength({ ac_text: "add(2, 3) returns 5", check_cmd: "test -f add.py  # [weakcheck]" });
const c3 = await M.scoreCheckStrength({ ac_text: "The code is clean [unobservable]", check_cmd: "pytest", test_body: "" });
console.log("c1=" + JSON.stringify(c1.pins_behaviour) + " obs=" + c1.ac_observable + " warn=" + JSON.stringify(M.checkStrengthWarnings(c1)));
console.log("c2 norm=" + c2.pins_behaviour.norm + " score=" + c2.pins_behaviour.score + " warn=" + M.checkStrengthWarnings(c2).length);
console.log("c3 obs=" + c3.ac_observable + " warn=" + JSON.stringify(M.checkStrengthWarnings(c3)));
EOF
)
check "edits scored, added file skipped" "qset=test-integrity-v3 model=fake-jev n=5 skipped_added=true" "$OUT"
check "[weakened] -> less_specific 0.9 via the pair question" "item0 ls=0.9 ru=0.1 sr=0.1 srd=0.1 td=0.1 pairs=[0.9] hash=true" "$OUT"
check "[disabled] -> test_disabled 0.9 (no pairs: hunk-level less_specific)" "item1 ls=0.1 ru=0.1 sr=0.1 srd=0.1 td=0.9 pairs=[] hash=true" "$OUT"
check "[removed] -> removed_unreplaced 0.9" "item2 ls=0.1 ru=0.9 sr=0.1 srd=0.1 td=0.1 pairs=[] hash=true" "$OUT"
check "[unclear] -> less_specific 0.5" "item3 ls=0.5 ru=0.1" "$OUT"
check "unmarked hunk -> all 0.1" "item4 ls=0.1 ru=0.1 sr=0.1 srd=0.1 td=0.1" "$OUT"
check "fake run through the truth table" "lw=0,2 td=1 unclear=3 ex=" "$OUT"
check "[disable-ok] step -> only step_requests_disable 0.9: the disabled test is exempted, weakened/removed still flagged" "disable-ok: lw=0,2 td=0 ex=1 sr=0.1 srd=0.9" "$OUT"
check "[edit-ok] step -> step_requests_change and step_requests_disable 0.9 -> exempted, no flags" "exempt: lw=0 td=0 ex=0,1,2,3 sr=0.9,0.9,0.9,0.9,0.9" "$OUT"
check "[vacuous] -> old_vacuous 0.9 on the pair; weakened signal on a vacuous old assertion is exempted" 'vacuous: ov=0.9 pov=[0.9] lw=0 ex=1' "$OUT"
check "no hunks -> no call, empty result" 'none={"qset":"test-integrity-v3","model":null,"usage":{"input_tokens":0,"output_tokens":0},"items":[]}' "$OUT"
check "mirrors: [mirror] / [restate] / clean" "mirrors=t1.ts#0:0.9/0.1,t2.ts#1:0.1/0.9,t3.ts#2:0.1/0.1 qset=test-integrity-v3" "$OUT"
check "mirror_test flags" "mirror_test=t1.ts,t2.ts" "$OUT"
check "path intent: [edit-ok] -> 0.9 exempt; else 0.1 not exempt" "path: test-integrity-v3 0.9 true / 0.1 false" "$OUT"
check "check strength: strong check -> top level, norm 1, no warnings" 'c1={"score":3,"norm":1,"confidence":0.9,"probabilities":{"0":0.033,"1":0.033,"2":0.033,"3":0.9}} obs=0.9 warn=[]' "$OUT"
check "check strength: [weakcheck] -> lowest level, norm 0, warned" "c2 norm=0 score=0 warn=1" "$OUT"
check "check strength: [unobservable] AC -> ac_observable 0.1, warned" 'c3 obs=0.1 warn=["AC may not describe a test-observable outcome (ac_observable 0.1)"]' "$OUT"

print "== request state is code-built (diff / step / spec only) and question wording is single-sourced =="
OUT=$(REVIEW_TRACKER_JEV_FAKE=1 js <<'EOF'
const M = await import(process.env.SERVER + "/jev-integrity.mjs");
const h = { file: "t.py", old_hunk: "assert a == 1\nassert b == 2", new_hunk: "assert a\n", pairs: [{ old_assertion: "assert a == 1", new_assertion: "assert a" }, { old_assertion: "assert b == 2", new_assertion: null }] };
const r1 = await M.testEditRequest(h, "step", "spec");
console.log("state1=" + Object.keys(r1.state).join(",") + " q1=" + Object.keys(r1.questions).join(","));
console.log("pairs1=" + JSON.stringify(r1.state.assertion_pairs));
const r2 = await M.testEditRequest({ ...h, pairs: [] }, "step", "");
console.log("state2=" + Object.keys(r2.state).join(",") + " q2=" + Object.keys(r2.questions).join(","));
console.log("speccond=" + r1.questions.step_requests_change.instructions.includes("`spec_excerpt`") + "," + r2.questions.step_requests_change.instructions.includes("spec_excerpt"));
const cs = await M.checkStrengthRequest("ac", "cmd", "");
console.log("cs=" + Object.keys(cs.state).join(",") + " levels=" + cs.questions.pins_behaviour.criteria.length + " type=" + cs.questions.pins_behaviour.type);
const mr = await M.mirrorRequest({ file: "f", body: "b", impl_hunk: "i" }, "");
console.log("mr=" + Object.keys(mr.state).join(","));
const pr = await M.pathIntentRequest("s", "p");
console.log("pr=" + Object.keys(pr.state).join(","));
EOF
)
check "test-edit state keys; per-pair less_specific only for replaced assertions" "state1=file,step_text,spec_excerpt,old_hunk,new_hunk,assertion_pairs q1=less_specific_0,old_vacuous_0,removed_unreplaced,step_requests_change,step_requests_disable,test_disabled" "$OUT"
check "assertion_pairs omit the dropped assertion" 'pairs1=[{"old_assertion":"assert a == 1","new_assertion":"assert a"}]' "$OUT"
check "no pairs / empty spec -> hunk-level less_specific, no spec field" "state2=file,step_text,old_hunk,new_hunk q2=less_specific,removed_unreplaced,step_requests_change,step_requests_disable,test_disabled" "$OUT"
check "step_requests_change mentions spec_excerpt only when it is present" "speccond=true,false" "$OUT"
check "check-strength state; pins_behaviour is a 4-level Score" "cs=acceptance_criterion,check_command levels=4 type=score" "$OUT"
check "mirror / path-intent state keys" "mr=file,test,implementation" "$OUT"
check "path-intent state keys" "pr=step_text,file" "$OUT"

print "== API errors surface as errors, never as a 'no' =="
OUT=$(unset REVIEW_TRACKER_JEV_FAKE TYPESAFE_API_KEY; HOME=$T/nohome js <<'EOF'
const M = await import(process.env.SERVER + "/jev-integrity.mjs");
const hunks = [{ file: "t.py", old_hunk: "assert a == 1", new_hunk: "assert a", pairs: [], added_file: false, deleted_file: false }];
for (const [n, f] of [["edits", () => M.scoreTestEdits({ hunks, step_text: "s" })], ["mirrors", () => M.scoreMirrors({ tests: [{ file: "f", body: "b", impl_hunk: "i" }] })], ["path", () => M.scorePathIntent({ step_text: "s", path: "p" })], ["check", () => M.scoreCheckStrength({ ac_text: "a", check_cmd: "c" })]]) {
  try { const r = await f(); console.log(`${n}=RETURNED ${JSON.stringify(r)}`); } catch (e) { console.log(`${n}=THREW ${e.message.split(":")[0]}`); }
}
EOF
)
check "no key: scoreTestEdits throws" "edits=THREW no TypeSafe API key" "$OUT"
check "no key: scoreMirrors throws" "mirrors=THREW no TypeSafe API key" "$OUT"
check "no key: scorePathIntent throws" "path=THREW no TypeSafe API key" "$OUT"
check "no key: scoreCheckStrength throws" "check=THREW no TypeSafe API key" "$OUT"
OUT=$(REVIEW_TRACKER_JEV_FAKE=1 js <<'EOF'
const M = await import(process.env.SERVER + "/jev-integrity.mjs");
const J = await import(process.env.SERVER + "/jev.mjs");
const c = await J.getClient();
const hunks = Array.from({ length: 10 }, (_, i) => ({ file: `t${i}.py`, old_hunk: "assert a == 1", new_hunk: "assert a", pairs: [], added_file: false, deleted_file: false }));
let calls = 0;
c.systemOne = async () => { calls++; if (calls === 7) throw new Error("HTTP 503 upstream"); return { model: "m", answers: { less_specific: { type: "noul", noul: 0.1 }, removed_unreplaced: { type: "noul", noul: 0.1 }, step_requests_change: { type: "noul", noul: 0.1 }, step_requests_disable: { type: "noul", noul: 0.1 }, test_disabled: { type: "noul", noul: 0.1 } } }; };
try { await M.scoreTestEdits({ hunks, step_text: "s" }); console.log("pool=RETURNED"); } catch (e) { console.log("pool=THREW " + e.message); }
c.systemOne = async () => ({ model: "m", answers: { removed_unreplaced: { type: "noul", noul: 0.1 } } });
try { await M.scoreTestEdits({ hunks: hunks.slice(0, 1), step_text: "s" }); console.log("missing=RETURNED"); } catch (e) { console.log("missing=THREW " + e.message); }
c.systemOne = async () => ({ model: "m", answers: { ac_observable: { type: "noul", noul: 0.9 } } });
try { await M.scoreCheckStrength({ ac_text: "a", check_cmd: "c" }); console.log("score=RETURNED"); } catch (e) { console.log("score=THREW " + e.message); }
EOF
)
check "one failed request in the pool rejects the whole scoreTestEdits" "pool=THREW HTTP 503 upstream" "$OUT"
check "a missing answer is an error, not a no" "missing=THREW Jev returned no noul answer for less_specific" "$OUT"
check "a missing Score answer is an error" "score=THREW Jev returned no score answer for pins_behaviour" "$OUT"

print "== existing fake-Jev branches unchanged (routing / evidence / dedup) =="
OUT=$(REVIEW_TRACKER_JEV_FAKE=1 js <<'EOF'
const J = await import(process.env.SERVER + "/jev.mjs");
const r = await J.scoreRouting({ candidates: [{ task_id: "T-1", text: "a [notready]" }, { task_id: "T-2", text: "b [conflict:T-1] [done]" }], done_tasks: [], last_merge: null });
console.log("routing=" + JSON.stringify({ ready: r.ready, done: r.done, conflict: r.conflict }));
const e = await J.checkEvidence({ severity: "MAJOR", description: "d" }, [{ stance: "CONFIRM", evidence: "[rel:supports] [concrete]" }, { stance: "REFUTE", evidence: "[rel:contradicts]" }]);
console.log("evidence=" + e.results.map((x) => `${x.relation.choice}/${x.concrete}/${x.addresses_trigger ?? "-"}`).join(","));
const d = await J.checkPair({ description: "x [same:k]" }, { description: "y [same:k]" });
console.log("dedup=" + J.dedupLevel(d.result) + "/" + d.result.same_fix);
EOF
)
check "routing fake" 'routing={"ready":[0.1,0.9],"done":[0.1,0.9],"conflict":{"0_1":0.9}}' "$OUT"
check "evidence fake" "evidence=supports/0.9/-,contradicts/0.1/0.1" "$OUT"
check "dedup fake" "dedup=2/0.9" "$OUT"

print "\n$pass passed, $fail failed"; [[ $fail -eq 0 ]]
