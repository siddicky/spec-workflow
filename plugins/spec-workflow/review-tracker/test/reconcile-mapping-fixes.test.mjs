// reconcile_review checks every resolution of a call: the refusals come back together, nothing from the call is
// recorded, and each refused new/duplicate mapping names its fix (this lane's entries the rule accepts it onto, and the
// exact ledger_add call for an entry of its own). Following the fixes verbatim is accepted on the next call.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const TD = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-reconcile-fixes-"));
Object.assign(process.env, {
  REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_REX: "0",
  REVIEW_TRACKER_NO_FSYNC: "1",
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TD, "../companions"),
});
const { tools } = await import("../server/review-tracker.mjs");

function newRun(name) {
  const base = path.join(root, name);
  fs.mkdirSync(base, { recursive: true });
  const run = tools.create_run.run({ name, lanes: [{ lane: "codex", role: "verify" }, { lane: "claude", role: "verify" }], base_dir: base, monotonic_gate: true });
  const prompt = path.join(base, "prompt.md");
  fs.writeFileSync(prompt, "review this\n");
  return { run_id: run.run_id, base, prompt };
}
const trackerOf = (r) => path.join(r.base, "review-run/tracker.json");
const stateOf = (r) => JSON.parse(fs.readFileSync(trackerOf(r), "utf8"));
const review = (rev, findings) => ({ schema_version: 1, reviewed_revision: rev, findings });
function reviewIn(r, laneName, findings) {
  const a = tools.assign_task.run({ run_id: r.run_id, lane: laneName, prompt_file: r.prompt });
  const cfg = JSON.parse(fs.readFileSync(a.lane_config, "utf8"));
  const rev = cfg.target?.snapshot ?? "rev-1";
  const mustFix = findings.filter((f) => ["CRITICAL", "MAJOR"].includes(f.severity)).length;
  fs.writeFileSync(a.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify(review(rev, findings))}\n${mustFix ? `VERDICT: FIX-FIRST (${mustFix} must-fix)` : "VERDICT: SHIP"}\n`);
  tools.record_result.run({ run_id: r.run_id, lane: laneName });
}
const CLAIM = { scope_kind: "requirement", scope_ref: "AC-2", trigger: "a sync applies a change", consequence: "the change is lost" };
const add = (r, extra) => tools.ledger_add.run({ run_id: r.run_id, description: "ledger entry", evidence: "read it", lane: "codex", ...extra });
const reconcile = (r, resolutions) => tools.reconcile_review.run({ run_id: r.run_id, lane: "codex", resolutions });

test("every refused mapping of one call is listed with its fix, nothing is recorded, and the fixes are accepted as given", () => {
  const r = newRun("batch");
  reviewIn(r, "codex", [
    { local_id: "D10", severity: "NOTE", realism: "EXPECTED", description: "apply.test.ts:12 does not pin the retry count", evidence: "read the test", coverage: true },
    { local_id: "V5", severity: "MINOR", realism: "EXPECTED", description: "apply.test.ts:30 never checks the lost-change path", evidence: "read the test", coverage: true },
    { local_id: "OK1", severity: "MINOR", realism: "EXPECTED", description: "apply.ts:9 logs at the wrong level", evidence: "read it" },
  ]);
  const minor = add(r, { severity: "MINOR", description: "a MINOR production finding" });
  const stakes = add(r, { severity: "MAJOR", ...CLAIM, scope_kind: "stakes", description: "a stake breaks" });
  const ok = add(r, { severity: "MINOR", description: "the log level" });
  const note = add(r, { severity: "NOTE", coverage: true, description: "retry count not pinned" });

  const before = fs.readFileSync(trackerOf(r), "utf8");
  let err;
  try {
    reconcile(r, [
      { local_id: "D10", disposition: "new", finding_id: minor.id, evidence: "same gap" },
      { local_id: "OK1", disposition: "new", finding_id: ok.id, evidence: "the log level" },
      { local_id: "V5", disposition: "new", finding_id: stakes.id, evidence: "same gap" },
    ]);
  } catch (e) { err = e; }
  assert.ok(err, "the call is refused");
  assert.equal(fs.readFileSync(trackerOf(r), "utf8"), before, "nothing from the refused call was recorded, the valid OK1 included");
  assert.match(err.message, /^2 resolutions refused; nothing from this call was recorded/);
  assert.match(err.message, new RegExp(`- D10 is a NOTE coverage finding: it cannot become ${minor.id}, a MINOR finding \\(map it to its own entry\\)\\. Fix: if ${note.id} records this same defect, map it new there`));
  assert.match(err.message, new RegExp(`- V5 is a coverage finding: it cannot become ${stakes.id}, a stakes finding it does not share\\. Fix: if ${minor.id} records this same defect, map it new there \\(the rule accepts it as it stands\\); otherwise give it its own entry: ledger_add `));
  assert.doesNotMatch(err.message, /OK1/);

  const fixes = err.nextAction.mapping_fixes;
  assert.deepEqual(err.nextAction.refused, ["D10", "V5"]);
  const d10 = fixes.find((x) => x.local_id === "D10");
  const v5 = fixes.find((x) => x.local_id === "V5");
  assert.deepEqual(d10.fits, [note.id], "only the NOTE coverage entry of this lane takes D10");
  assert.deepEqual(v5.fits, [minor.id], "the MINOR entry takes a MINOR coverage finding; the stakes entry does not");
  assert.equal(v5.ledger_add.coverage, true);
  assert.equal(v5.ledger_add.severity, "MINOR");

  // follow the fixes exactly as given: D10 onto the entry named, V5 onto an entry of its own
  const own = tools.ledger_add.run(v5.ledger_add);
  const res = reconcile(r, [
    { local_id: "D10", disposition: "new", finding_id: d10.fits[0], evidence: "same gap" },
    { local_id: "OK1", disposition: "new", finding_id: ok.id, evidence: "the log level" },
    { ...v5.then_resolution, finding_id: own.id },
  ]);
  assert.deepEqual(res.pending, []);
  const resolutions = stateOf(r).lanes.codex.results.at(-1).review_reconciliation.resolutions;
  assert.deepEqual(Object.fromEntries(Object.entries(resolutions).map(([k, v]) => [k, v.finding_id])), { D10: note.id, OK1: ok.id, V5: own.id });
  assert.notEqual(stateOf(r).findings.find((x) => x.id === stakes.id).coverage, true, "the stakes entry kept its kind");
});

test("a single non-mapping refusal keeps its text, with no fix appended", () => {
  const r = newRun("single");
  reviewIn(r, "codex", [{ local_id: "N1", severity: "MINOR", realism: "EXPECTED", description: "x", evidence: "read it" }]);
  assert.throws(() => reconcile(r, [{ local_id: "Z9", disposition: "rejected", evidence: "no" }]), (e) => e.message === "unknown local_id" && e.nextAction === undefined);
});

test("on a runtime run a refused rejected/deferred resolution keeps its run_claim_check next_action, alone or in a batch", () => {
  const base = path.join(root, "runtime");
  fs.mkdirSync(base, { recursive: true });
  const git = (...a) => execFileSync("git", ["-C", base, ...a], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(base, "app.js"), "console.log(1)\n");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  const run = tools.create_run.run({ name: "runtime", lanes: [{ lane: "codex", role: "verify" }, { lane: "claude", role: "verify" }], base_dir: base, monotonic_gate: true, runtime: {} });
  const r = { run_id: run.run_id, base, prompt: path.join(root, "runtime-prompt.md") };
  fs.writeFileSync(r.prompt, "review this\n");
  reviewIn(r, "codex", [
    { local_id: "M1", severity: "MINOR", realism: "EXPECTED", description: "app.js:1 logs", evidence: "read it" },
    { local_id: "C1", severity: "NOTE", realism: "EXPECTED", description: "no test pins the log", evidence: "read it", coverage: true },
  ]);
  const deferred = { local_id: "M1", disposition: "deferred", evidence: "minor, later" };
  assert.throws(() => reconcile(r, [deferred]), (e) => /^codex\/M1 needs verified OrbStack evidence/.test(e.message) && e.nextAction?.tool === "run_claim_check");
  const minor = add(r, { severity: "MINOR", description: "a MINOR production finding" });
  let err;
  try { reconcile(r, [deferred, { local_id: "C1", disposition: "new", finding_id: minor.id, evidence: "same" }]); } catch (e) { err = e; }
  assert.match(err.message, /^2 resolutions refused/);
  assert.deepEqual(err.nextAction.refused, ["M1", "C1"]);
  assert.equal(err.nextAction.evidence_actions[0].local_id, "M1");
  assert.equal(err.nextAction.evidence_actions[0].next_action.tool, "run_claim_check");
  assert.equal(err.nextAction.mapping_fixes[0].local_id, "C1");
});

test("on a fix-locked cycle the hinted ledger_add is accepted verbatim, and so is the resolution after it", () => {
  const r = newRun("locked");
  const s = stateOf(r);
  s.fix_lock_cycles = { 1: { scope: "light", fix_only: true } };
  fs.writeFileSync(trackerOf(r), JSON.stringify(s, null, 2));
  reviewIn(r, "codex", [{ local_id: "V5", severity: "MINOR", realism: "EXPECTED", description: "apply.test.ts:30 never checks the lost-change path", evidence: "read the test", coverage: true }]);
  const stakes = add(r, { severity: "MAJOR", ...CLAIM, scope_kind: "stakes", scope: "in_diff", description: "a stake breaks" });
  let err;
  try { reconcile(r, [{ local_id: "V5", disposition: "new", finding_id: stakes.id, evidence: "same gap" }]); } catch (e) { err = e; }
  assert.match(err.message, /^V5 is a coverage finding: it cannot become F-\d+, a stakes finding it does not share\. Fix: /);
  const [fix] = err.nextAction.mapping_fixes;
  const own = tools.ledger_add.run(fix.ledger_add);
  assert.deepEqual(reconcile(r, [{ ...fix.then_resolution, finding_id: own.id }]).pending, []);
});

test("a severity refusal keeps its own remedy: no entry of its own is offered, only the entries the rule accepts", () => {
  const r = newRun("severity");
  reviewIn(r, "codex", [{ local_id: "M1", severity: "MAJOR", realism: "EXPECTED", description: "apply.ts:40 drops the change", evidence: "ran it", ...CLAIM }]);
  const note = add(r, { severity: "NOTE", description: "a note" });
  const major = add(r, { severity: "MAJOR", ...CLAIM, description: "the change is dropped" });
  let err;
  try { reconcile(r, [{ local_id: "M1", disposition: "new", finding_id: note.id, evidence: "same" }]); } catch (e) { err = e; }
  assert.match(err.message, new RegExp(`^ledger severity NOTE is below the review's MAJOR: pass downgrade_evidence \\(realism: why it is EDGE\\) or map it to a ledger finding of at least that severity\\. Fix: if ${major.id} records this same defect, map it new there \\(the rule accepts it as it stands\\)$`));
  const [fix] = err.nextAction.mapping_fixes;
  assert.deepEqual(fix.fits, [major.id]);
  assert.equal(fix.ledger_add, undefined);
});

test("a test_hardening finding refused onto a MAJOR entry gets a ledger_add that keeps test_hardening, accepted verbatim", () => {
  const r = newRun("hardening");
  reviewIn(r, "codex", [{ local_id: "TH", severity: "MINOR", realism: "EXPECTED", description: "apply.test.ts:12 would also pass a wrong rounding", evidence: "read the test", test_hardening: true }]);
  const major = add(r, { severity: "MAJOR", ...CLAIM, description: "the change is dropped" });
  let err;
  try { reconcile(r, [{ local_id: "TH", disposition: "new", finding_id: major.id, evidence: "same" }]); } catch (e) { err = e; }
  assert.match(err.message, new RegExp(`^TH is test_hardening: it cannot become ${major.id}, a MAJOR finding \\(map it to its own MINOR/NOTE entry\\)\\. Fix: give it its own entry: ledger_add `));
  const [fix] = err.nextAction.mapping_fixes;
  assert.equal(fix.ledger_add.test_hardening, true);
  assert.equal(fix.ledger_add.severity, "MINOR");
  const own = tools.ledger_add.run(fix.ledger_add);
  assert.deepEqual(reconcile(r, [{ ...fix.then_resolution, finding_id: own.id }]).pending, []);
  assert.equal(stateOf(r).findings.find((x) => x.id === own.id).test_hardening, true);
});
