// Review-tracker contract of a monotonic_gate run: the flag is fixed at creation and echoed; test_hardening findings
// are capped non-blocking on every receipt path; a fix-locked cycle refuses new MAJOR coverage and OUTSIDE-DIFF
// findings; reconcile_review and ledger_add cannot cap a blocking defect through a "new" mapping, a duplicate or a
// stakes report; capped findings report capped_non_blocking and never stall next_action on adjudicate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defectOf, discretionaryFindings } from "../server/gate-model.mjs";
import { reviewSkeleton } from "../server/prompts.mjs";
import { makeRepo, installFakeDocker } from "./helpers/realign.mjs";

const TD = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(TD, "../server/review-tracker.mjs");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-monotonic-tracker-"));
Object.assign(process.env, {
  REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_REX: "0",
  REVIEW_TRACKER_NO_FSYNC: "1",
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TD, "../companions"),
});
const { tools, computeGate } = await import(SERVER);

function lane(cfg, calls) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, SPEC_LANE_CONFIG: cfg };
    delete env.REVIEW_TRACKER_NO_STDIO;
    const child = spawn(process.execPath, [SERVER, "--lane"], { env, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      out += d;
      const got = out.split("\n").filter(Boolean);
      if (got.length >= calls.length) { child.kill(); resolve(got.map((l) => JSON.parse(l)).sort((x, y) => x.id - y.id)); }
    });
    child.on("error", reject);
    calls.forEach((c, i) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i + 1, ...c }) + "\n"));
  });
}
const submit = (args) => ({ method: "tools/call", params: { name: "submit_review", arguments: args } });
const refusedWith = (res) => (res.result?.isError ? res.result.content[0].text : null);
const accepted = (res) => res.error === undefined && refusedWith(res) === null;

let runs = 0;
function newRun({ monotonic = true, reachability = false, lanes = [{ lane: "codex", role: "verify" }, { lane: "claude", role: "verify" }], ...extra } = {}) {
  const name = `mono-tracker-${++runs}`;
  const base = path.join(root, name);
  fs.mkdirSync(base, { recursive: true });
  const run = tools.create_run.run({ name, lanes, base_dir: base, ...(monotonic ? { monotonic_gate: true } : {}), ...(reachability ? { reachability_rules: true } : {}), ...extra });
  const prompt = path.join(base, "prompt.md");
  fs.writeFileSync(prompt, "review this\n");
  return { run, run_id: run.run_id, base, prompt };
}
const trackerOf = (r) => path.join(r.base, "review-run/tracker.json");
const stateOf = (r) => JSON.parse(fs.readFileSync(trackerOf(r), "utf8"));
function patch(r, fn) {
  const s = stateOf(r);
  fn(s);
  fs.writeFileSync(trackerOf(r), JSON.stringify(s, null, 2));
}
const lock = (r, cycle = 1) => patch(r, (s) => { s.fix_lock_cycles = { ...(s.fix_lock_cycles ?? {}), [String(cycle)]: { scope: "light", fix_only: true } }; });
function assign(r, laneName = "codex") {
  const a = tools.assign_task.run({ run_id: r.run_id, lane: laneName, prompt_file: r.prompt });
  const cfg = JSON.parse(fs.readFileSync(a.lane_config, "utf8"));
  return { a, cfg, rev: cfg.target?.snapshot ?? "rev-1" };
}
const review = (rev, ...findings) => ({ schema_version: 1, reviewed_revision: rev, findings });
const CLAIM = { scope_kind: "requirement", scope_ref: "AC-2", trigger: "a sync applies a change", consequence: "the change is lost" };
const major = (extra = {}) => ({ local_id: "D1", severity: "MAJOR", realism: "EXPECTED", description: "sync/apply.ts:40 drops the change", evidence: "ran the sync", ...CLAIM, ...extra });
const minorTH = (extra = {}) => ({ local_id: "D1", severity: "MINOR", realism: "EXPECTED", description: "sync/apply.test.ts:12 would also pass a wrong rounding", evidence: "read the test", test_hardening: true, ...extra });
const minorCov = (extra = {}) => ({ local_id: "D1", severity: "MINOR", realism: "EXPECTED", description: "sync/apply.test.ts:12 does not pin the retry count", evidence: "read the test", coverage: true, ...extra });

// Hands a lane's review in through the SPEC_FLOW_REVIEW fallback line and records it.
function handIn(r, laneName, rev, findings) {
  const { a } = r.assigned?.[laneName] ?? assign(r, laneName);
  const mustFix = findings.filter((f) => ["CRITICAL", "MAJOR"].includes(f.severity)).length;
  fs.writeFileSync(a.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify(review(rev, ...findings))}\n${mustFix ? `VERDICT: FIX-FIRST (${mustFix} must-fix)` : "VERDICT: SHIP"}\n`);
  tools.record_result.run({ run_id: r.run_id, lane: laneName });
  return stateOf(r).lanes[laneName].results.at(-1).review_reconciliation;
}
function reviewIn(r, laneName, findings) {
  const { a, rev } = assign(r, laneName);
  r.assigned = { ...(r.assigned ?? {}), [laneName]: { a } };
  const receipt = handIn(r, laneName, rev, findings);
  delete r.assigned[laneName];
  return { receipt, rev };
}
const add = (r, extra) => tools.ledger_add.run({ run_id: r.run_id, description: "ledger entry", evidence: "read it", ...extra });
const addMajor = (r, extra = {}) => add(r, { severity: "MAJOR", lane: "codex", ...CLAIM, ...extra });
const reconcile = (r, laneName, resolutions, extra = {}) => tools.reconcile_review.run({ run_id: r.run_id, lane: laneName, resolutions, ...extra });
const gate = (r) => computeGate(stateOf(r));
const findingOf = (r, id) => stateOf(r).findings.find((f) => f.id === id);
const unchanged = (r, fn, pattern) => {
  const before = fs.readFileSync(trackerOf(r), "utf8");
  assert.throws(fn, pattern);
  assert.equal(fs.readFileSync(trackerOf(r), "utf8"), before, "a refused call left the ledger untouched");
};

test("P-1.1 create_run refuses a non-boolean monotonic_gate and echoes true on create_run, get_run and status", () => {
  for (const bad of ["yes", 1, null, {}]) {
    const base = path.join(root, `bad-${String(bad)}-${++runs}`);
    fs.mkdirSync(base, { recursive: true });
    assert.throws(() => tools.create_run.run({ name: "bad", lanes: ["codex"], base_dir: base, monotonic_gate: bad }), /monotonic_gate must be a boolean/);
  }
  const r = newRun();
  assert.equal(r.run.monotonic_gate, true);
  assert.equal(tools.get_run.run({ run_id: r.run_id }).monotonic_gate, true);
  assert.equal(tools.status.run({ run_id: r.run_id }).monotonic_gate, true);
  assert.equal(r.run.server_version, "1.39.0");
  assert.equal(assign(r).cfg.monotonic_gate, true);
});

test("P-1.1 a run without monotonic_gate, or with false, omits the flag everywhere", () => {
  for (const extra of [{}, { monotonic_gate: false }]) {
    const r = newRun({ monotonic: false, ...extra });
    for (const out of [r.run, tools.get_run.run({ run_id: r.run_id }), tools.status.run({ run_id: r.run_id }), stateOf(r)])
      assert.equal(Object.hasOwn(out, "monotonic_gate"), false);
    const { cfg } = assign(r);
    assert.equal(Object.hasOwn(cfg, "monotonic_gate"), false);
    assert.equal(Object.hasOwn(cfg, "fix_locked"), false);
    assert.equal(Object.hasOwn(gate(r), "capped_non_blocking"), false);
    assert.equal(Object.hasOwn(gate(r), "fix_lock_cycle"), false);
  }
});

test("P-2.1 create_run cycle-1 skeletons carry the test_hardening rule only on a monotonic_gate run", () => {
  for (const stage of ["ralplan", "gate"]) {
    const flagged = newRun({ skeleton_stage: stage });
    for (const l of Object.values(flagged.run.lanes)) assert.match(l.prompt_skeleton, /test_hardening: true/);
    const plain = newRun({ monotonic: false, skeleton_stage: stage });
    for (const l of Object.values(plain.run.lanes)) assert.doesNotMatch(l.prompt_skeleton, /test_hardening/);
  }
  const r = newRun();
  assert.match(assign(r).a.prompt_skeleton ?? fs.readFileSync(path.join(r.base, "review-run", r.run_id, "c1", "skeletons", "codex.md"), "utf8"), /test_hardening: true/);
});

test("P-2.1 submit_review accepts a MINOR/NOTE test_hardening finding with no reachability and refuses MAJOR, CRITICAL and gate_defect", async () => {
  for (const reachability of [false, true]) {
    const r = newRun({ reachability });
    const { a, rev } = assign(r);
    const got = await lane(a.lane_config, [
      submit(review(rev, minorTH())),
      submit(review(rev, minorTH({ severity: "NOTE" }))),
      submit(review(rev, minorTH({ severity: "MAJOR", ...CLAIM }))),
      submit(review(rev, minorTH({ severity: "CRITICAL", ...CLAIM }))),
      submit(review(rev, minorTH({ severity: "MAJOR", ...CLAIM, gate_defect: true }))),
      submit(review(rev, minorTH({ test_hardening: "yes" }))),
    ]);
    assert.ok(accepted(got[0]), `reachability=${reachability}: ${got[0].result?.content?.[0]?.text}`);
    assert.ok(accepted(got[1]), `reachability=${reachability}: ${got[1].result?.content?.[0]?.text}`);
    assert.match(refusedWith(got[2]), /test_hardening finding is MINOR or NOTE/);
    assert.match(refusedWith(got[3]), /test_hardening finding is MINOR or NOTE/);
    assert.match(refusedWith(got[4]), /never a gate defect/);
    assert.match(refusedWith(got[5]), /test_hardening/);
  }
  const plain = newRun({ monotonic: false, reachability: true });
  const { a, rev } = assign(plain);
  const [res] = await lane(a.lane_config, [submit(review(rev, minorTH()))]);
  assert.match(refusedWith(res), /D1: reachability required/, "without monotonic_gate test_hardening earns no reachability exemption");
});

test("P-2.1 the SPEC_FLOW_REVIEW fallback at record_result checks test_hardening on v1 and v0, with and without reachability_rules", () => {
  for (const review_contract_version of [1, 0]) for (const reachability of [false, true]) {
    const where = `v${review_contract_version} reachability=${reachability}`;
    const ok = newRun({ reachability, review_contract_version });
    const okReceipt = reviewIn(ok, "codex", [minorTH()]).receipt;
    assert.ok(okReceipt, `${where}: a handed-in review is receipt-checked`);
    assert.equal(okReceipt.error, undefined, where);
    assert.equal(okReceipt.findings[0].test_hardening, true);
    const note = reviewIn(newRun({ reachability, review_contract_version }), "codex", [minorTH({ severity: "NOTE" })]).receipt;
    assert.equal(note?.error, undefined, `${where} NOTE`);
    for (const [finding, pattern] of [
      [minorTH({ severity: "CRITICAL", ...CLAIM }), /test_hardening finding is MINOR or NOTE/],
      [minorTH({ test_hardening: "yes" }), /test_hardening must be true or false/],
    ]) assert.match(reviewIn(newRun({ reachability, review_contract_version }), "codex", [finding]).receipt?.error ?? "", pattern, where);

    const bad = newRun({ reachability, review_contract_version });
    const { receipt, rev } = reviewIn(bad, "codex", [minorTH({ severity: "MAJOR", ...CLAIM })]);
    assert.match(receipt?.error ?? "", /test_hardening finding is MINOR or NOTE/, where);
    const entry = add(bad, { severity: "MINOR", lane: "codex", test_hardening: true });
    const resolutions = [{ local_id: "D1", disposition: "new", finding_id: entry.id, evidence: "new" }];
    assert.throws(() => reconcile(bad, "codex", resolutions, { review_result: review(rev, minorTH({ gate_defect: true, severity: "MAJOR", ...CLAIM })) }), /test_hardening/, where);
    assert.throws(() => reconcile(bad, "codex", resolutions, { review_result: review(rev, minorTH({ severity: "CRITICAL", ...CLAIM })), count_mismatch_evidence: "x" }), /MINOR or NOTE/, where);
    const repaired = reconcile(bad, "codex", resolutions, { review_result: review(rev, minorTH()), count_mismatch_evidence: "the hardening note is MINOR" });
    assert.deepEqual(repaired.pending, [], where);
    assert.equal(stateOf(bad).lanes.codex.results.at(-1).review_reconciliation.error, undefined, where);
  }
});

test("P-2.2 direct ledger_add takes pure test_hardening and refuses it with gate_defect or CRITICAL without touching the ledger", () => {
  const r = newRun();
  const th = addMajor(r, { test_hardening: true });
  assert.equal(th.test_hardening, true);
  const base = addMajor(r, { description: "production defect" });
  unchanged(r, () => addMajor(r, { test_hardening: true, gate_defect: true }), /never a gate defect/);
  unchanged(r, () => addMajor(r, { lane: "claude", duplicate_of: base.id, test_hardening: true, gate_defect: true }), /never a gate defect/);
  unchanged(r, () => add(r, { severity: "CRITICAL", lane: "codex", ...CLAIM, test_hardening: true }), /never CRITICAL/);
  unchanged(r, () => add(r, { severity: "MINOR", test_hardening: "yes" }), /test_hardening must be a boolean/);
});

test("P-2.2 a pure test_hardening defect caps MAJOR to MINOR, keeps NOTE, is listed capped and never holds the gate", () => {
  const r = newRun();
  const m = addMajor(r, { test_hardening: true });
  const n = add(r, { severity: "NOTE", lane: "codex", test_hardening: true });
  const g = gate(r);
  const capped = Object.fromEntries(g.capped_non_blocking.map((d) => [d.id, d]));
  assert.equal(capped[m.id].severity, "MINOR");
  assert.equal(capped[m.id].severity_uncapped, "MAJOR");
  assert.equal(capped[m.id].capped_reason, "test_hardening");
  assert.equal(capped[n.id].severity, "NOTE");
  assert.ok(!g.unadjudicated_must_fix.includes(m.id));
  assert.ok(g.warnings.some((w) => w.startsWith("capped non-blocking")));
  const plain = newRun({ monotonic: false });
  const p = addMajor(plain, { test_hardening: true });
  assert.ok(gate(plain).unadjudicated_must_fix.includes(p.id), "unflagged runs never cap");
});

test("P-2.2 reviewRuntimeStatus reports capped_non_blocking for unadjudicated and ADOPTED, FIXED-attested capped findings before any receipt lookup", () => {
  const r = newRun();
  const open = addMajor(r, { test_hardening: true });
  const adopted = addMajor(r, { test_hardening: true, description: "adopted hardening" });
  const plainMinor = add(r, { severity: "MINOR", lane: "codex" });
  patch(r, (s) => {
    const f = s.findings.find((x) => x.id === adopted.id);
    f.disposition = "ADOPTED";
    f.adjudicated_seq = ++s.event_seq;
    f.runtime_disposition = "E-verified";
    f.fix_log = [{ seq: ++s.event_seq, cycle: 1 }];
    f.attestations = [{ lane: "claude", stance: "FIXED", evidence: "E-verified", cycle: 1, seq: ++s.event_seq }];
  });
  const state = { ...stateOf(r), runtime: {} };
  const claims = Object.fromEntries(computeGate(state).runtime_claims.map((c) => [c.claim, c.status]));
  assert.equal(claims[open.id], "capped_non_blocking");
  assert.equal(claims[adopted.id], "capped_non_blocking");
  assert.equal(claims[plainMinor.id], "pending", "an uncapped finding keeps its runtime status");
  assert.ok(!computeGate(state).reasons.some((x) => x.includes(open.id) || x.includes(adopted.id)));
});

test("P-3.1 a test_hardening or coverage local finding never becomes a blocking ledger entry via new, in either order", () => {
  const r = newRun();
  reviewIn(r, "codex", [minorTH({ local_id: "TH" }), minorCov({ local_id: "COV" }), major({ local_id: "P1" }), major({ local_id: "P2", description: "second production defect" }), minorCov({ local_id: "COV2", description: "second coverage gap" }), minorTH({ local_id: "TH2", description: "second hardening note" })]);
  const prod = addMajor(r, { scope_kind: "requirement" });
  const gd = addMajor(r, { gate_defect: true, description: "the check ran no test" });
  const stakes = addMajor(r, { scope_kind: "stakes", description: "a stake" });
  for (const local of ["TH", "COV"]) for (const target of [prod, gd, stakes])
    unchanged(r, () => reconcile(r, "codex", [{ local_id: local, disposition: "new", finding_id: target.id, evidence: "same defect" }]), /cannot become/);
  for (const local of ["TH", "COV"]) assert.throws(() => reconcile(r, "codex", [{ local_id: local, disposition: "new", finding_id: prod.id, evidence: "x", downgrade_evidence: "EDGE" }]), /cannot become/);
  assert.ok(gate(r).unadjudicated_must_fix.includes(prod.id), "the production MAJOR still holds");

  reconcile(r, "codex", [{ local_id: "P1", disposition: "new", finding_id: prod.id, evidence: "the production defect" }]);
  unchanged(r, () => reconcile(r, "codex", [{ local_id: "COV", disposition: "new", finding_id: prod.id, evidence: "same" }]), /already the new ledger entry of codex\/P1/);
  reconcile(r, "codex", [{ local_id: "P1", disposition: "new", finding_id: prod.id, evidence: "the production defect" }]);

  const covEntry = add(r, { severity: "MINOR", lane: "codex", description: "coverage gap" });
  reconcile(r, "codex", [{ local_id: "COV2", disposition: "new", finding_id: covEntry.id, evidence: "coverage gap" }]);
  assert.equal(findingOf(r, covEntry.id).coverage, true);
  const covMajor = addMajor(r, { coverage: true, description: "a coverage entry" });
  unchanged(r, () => reconcile(r, "codex", [{ local_id: "P2", disposition: "new", finding_id: covMajor.id, evidence: "x" }]), /coverage entry/);
  const thEntry = addMajor(r, { test_hardening: true, description: "a hardening entry" });
  unchanged(r, () => reconcile(r, "codex", [{ local_id: "P2", disposition: "new", finding_id: thEntry.id, evidence: "x" }]), /test_hardening entry|holds the gate on its own/);
  assert.ok(!gate(r).capped_non_blocking.some((d) => d.id === prod.id));
  assert.ok(gate(r).unadjudicated_must_fix.includes(prod.id));

  const thFresh = add(r, { severity: "MINOR", lane: "codex", description: "hardening entry" });
  reconcile(r, "codex", [{ local_id: "TH2", disposition: "new", finding_id: thFresh.id, evidence: "hardening" }]);
  assert.equal(findingOf(r, thFresh.id).test_hardening, true);
});

test("P-3.1 an ordinary coverage finding maps as new onto a fresh same-lane entry, and an identical retry passes", () => {
  const r = newRun();
  reviewIn(r, "codex", [major({ local_id: "C1", coverage: true })]);
  const entry = addMajor(r, { description: "test does not pin the retry" });
  const res = [{ local_id: "C1", disposition: "new", finding_id: entry.id, evidence: "coverage gap" }];
  reconcile(r, "codex", res);
  reconcile(r, "codex", res);
  assert.equal(findingOf(r, entry.id).coverage, true);
  assert.equal(stateOf(r).lanes.codex.results.at(-1).review_reconciliation.resolutions.C1.finding_id, entry.id);
});

test("P-3.1 coverage + gate_defect and coverage + stakes reconcile as new from submit_review and hold the gate on a locked cycle", async () => {
  for (const kind of [{ gate_defect: true }, { scope_kind: "stakes" }]) {
    const r = newRun({ skeleton_stage: "gate", lanes: [{ lane: "codex", role: "verify" }] });
    lock(r);
    const { a, rev } = assign(r);
    const f = major({ local_id: "G1", coverage: true, ...kind });
    const [res] = await lane(a.lane_config, [submit(review(rev, f))]);
    assert.ok(accepted(res), res.result?.content?.[0]?.text);
    tools.record_result.run({ run_id: r.run_id, lane: "codex" });
    const entry = addMajor(r, { ...kind, coverage: true, scope_kind: kind.scope_kind ?? "requirement" });
    reconcile(r, "codex", [{ local_id: "G1", disposition: "new", finding_id: entry.id, evidence: "the gate defect" }]);
    const g = tools.gate_status.run({ run_id: r.run_id });
    assert.equal(g.gate, "HELD");
    assert.ok(g.unadjudicated_must_fix.includes(entry.id), JSON.stringify(kind));
    assert.ok(!(g.capped_non_blocking ?? []).some((d) => d.id === entry.id));
  }
});

test("P-3.1 a blocking local finding is never folded into a capped defect as duplicate or new", () => {
  const locked = newRun();
  lock(locked);
  reviewIn(locked, "codex", [
    major({ local_id: "IN", diff_scope: "IN-DIFF" }),
    major({ local_id: "COV", coverage: true, description: "coverage gap" }),
    major({ local_id: "IN2", diff_scope: "IN-DIFF", description: "second regression" }),
  ]);
  const cappedCov = addMajor(locked, { lane: "claude", coverage: true, description: "capped coverage" });
  unchanged(locked, () => reconcile(locked, "codex", [{ local_id: "IN", disposition: "duplicate", finding_id: cappedCov.id, evidence: "same" }]), /holds the gate on its own/);
  reconcile(locked, "codex", [{ local_id: "COV", disposition: "duplicate", finding_id: cappedCov.id, evidence: "same coverage gap" }]);
  const outside = addMajor(locked, { scope: "outside_diff", description: "outside the fix diff" });
  assert.ok(gate(locked).capped_non_blocking.some((d) => d.id === outside.id));
  unchanged(locked, () => reconcile(locked, "codex", [{ local_id: "IN2", disposition: "new", finding_id: outside.id, evidence: "x" }]), /holds the gate on its own/);

  const open = newRun();
  reviewIn(open, "codex", [major({ local_id: "P1" })]);
  const th = addMajor(open, { lane: "claude", test_hardening: true });
  unchanged(open, () => reconcile(open, "codex", [{ local_id: "P1", disposition: "duplicate", finding_id: th.id, evidence: "same" }]), /holds the gate on its own/);
});

test("P-3.1 an identical coverage retry still passes after the entry gains a re-report", () => {
  const r = newRun();
  reviewIn(r, "codex", [major({ local_id: "C1", coverage: true })]);
  const entry = addMajor(r, { description: "test does not pin the retry" });
  const res = [{ local_id: "C1", disposition: "new", finding_id: entry.id, evidence: "coverage gap" }];
  reconcile(r, "codex", res);
  addMajor(r, { lane: "claude", coverage: true, duplicate_of: entry.id });
  reconcile(r, "codex", res);
  assert.equal(stateOf(r).lanes.codex.results.at(-1).review_reconciliation.resolutions.C1.finding_id, entry.id);
});

test("P-3.2 a test_hardening or coverage report merged with a blocking MAJOR keeps it must-fix in both orders", () => {
  for (const kind of [{ test_hardening: true }, { coverage: true }]) {
    const r = newRun();
    lock(r);
    const blocking = addMajor(r, { scope: "in_diff" });
    addMajor(r, { lane: "claude", duplicate_of: blocking.id, ...kind });
    const first = addMajor(r, { ...kind, description: "kind first" });
    addMajor(r, { lane: "claude", duplicate_of: first.id, scope: "in_diff" });
    const alone = addMajor(r, { ...kind, description: "standalone" });
    const g = gate(r);
    assert.ok(g.unadjudicated_must_fix.includes(blocking.id), JSON.stringify(kind));
    assert.ok(g.unadjudicated_must_fix.includes(first.id), JSON.stringify(kind));
    assert.ok(g.capped_non_blocking.some((d) => d.id === alone.id), JSON.stringify(kind));
  }
});

test("P-3.3 scope_kind stakes is kept at every severity on v0 and v1 so a locked MAJOR merged with it is never capped", () => {
  for (const review_contract_version of [0, 1]) {
    const r = newRun({ review_contract_version });
    lock(r);
    for (const severity of ["CRITICAL", "MAJOR", "MINOR", "NOTE"]) {
      const f = add(r, { severity, lane: "codex", ...CLAIM, scope_kind: "stakes", description: `${severity} stake` });
      assert.equal(f.scope_kind, "stakes", `v${review_contract_version} ${severity}`);
      const host = add(r, { severity: "MINOR", lane: "codex", description: `host ${severity}` });
      add(r, { severity, lane: "claude", ...CLAIM, scope_kind: "stakes", duplicate_of: host.id });
      assert.equal(findingOf(r, host.id).independent_reports.at(-1).scope_kind, "stakes", `v${review_contract_version} ${severity} re-report`);
    }
    const lockedMajor = addMajor(r, { coverage: true, description: "locked coverage MAJOR" });
    add(r, { severity: "MINOR", lane: "claude", scope_kind: "stakes", coverage: true, duplicate_of: lockedMajor.id });
    const stakeFirst = add(r, { severity: "MINOR", lane: "codex", scope_kind: "stakes", coverage: true, description: "stake first" });
    addMajor(r, { lane: "claude", coverage: true, duplicate_of: stakeFirst.id });
    const control = addMajor(r, { coverage: true, description: "locked coverage MAJOR alone" });
    const g = gate(r);
    assert.ok(g.unadjudicated_must_fix.includes(lockedMajor.id), `v${review_contract_version}`);
    assert.ok(g.unadjudicated_must_fix.includes(stakeFirst.id), `v${review_contract_version}`);
    assert.ok(g.capped_non_blocking.some((d) => d.id === control.id && d.capped_reason === "fix_lock"));
  }
  const legacy = newRun({ monotonic: false, review_contract_version: 0 });
  const m = add(legacy, { severity: "MINOR", lane: "codex", scope_kind: "stakes" });
  assert.equal(Object.hasOwn(m, "scope_kind"), false, "unflagged v0 keeps the legacy finding shape");
  tools.adjudicate.run({ run_id: legacy.run_id, finding_id: m.id, disposition: "ADOPTED", evidence: "checked" });
  assert.ok(discretionaryFindings(stateOf(legacy), 5).some((d) => d.finding_id === m.id), "legacy MINOR stays discretionary");
});

test("P-5.2 on a fix-locked cycle submit_review refuses new MAJOR coverage and OUTSIDE-DIFF, requires diff_scope, and takes regressions, CRITICAL, stakes and gate defects", async () => {
  const r = newRun({ skeleton_stage: "gate", lanes: [{ lane: "codex", role: "verify" }] });
  lock(r);
  const { a, cfg, rev } = assign(r);
  assert.equal(cfg.fix_locked, true);
  assert.match(a.prompt_skeleton, /Scope of this cycle: fix-only verification \(scope lock\)/);
  const got = await lane(a.lane_config, [
    submit(review(rev, major({ coverage: true, diff_scope: "IN-DIFF" }))),
    submit(review(rev, major())),
    submit(review(rev, major({ diff_scope: "OUTSIDE-DIFF" }))),
    submit(review(rev, major({ diff_scope: "IN-DIFF" }))),
    submit(review(rev, major({ severity: "CRITICAL", coverage: true }))),
    submit(review(rev, major({ scope_kind: "stakes", coverage: true }))),
    submit(review(rev, major({ gate_defect: true, coverage: true }))),
    submit(review(rev, minorCov())),
  ]);
  assert.match(refusedWith(got[0]), /no new MAJOR coverage/);
  assert.match(refusedWith(got[1]), /tag diff_scope IN-DIFF or OUTSIDE-DIFF/);
  assert.match(refusedWith(got[2]), /no new OUTSIDE-DIFF MAJOR/);
  for (const i of [3, 4, 5, 6, 7]) assert.ok(accepted(got[i]), `case ${i}: ${got[i].result?.content?.[0]?.text}`);

  const open = newRun({ skeleton_stage: "gate", lanes: [{ lane: "codex", role: "verify" }] });
  const o = assign(open);
  assert.equal(Object.hasOwn(o.cfg, "fix_locked"), false);
  const [res] = await lane(o.a.lane_config, [submit(review(o.rev, major({ coverage: true })))]);
  assert.ok(accepted(res), "an unlocked cycle takes a MAJOR coverage finding");
});

test("P-5.3 a locked cycle caps new MAJOR coverage, test_hardening and outside_diff findings and keeps regressions, CRITICAL, stakes and gate defects holding", () => {
  const r = newRun();
  lock(r);
  const cov = addMajor(r, { coverage: true, description: "coverage" });
  const outside = addMajor(r, { scope: "outside_diff", description: "outside" });
  const inDiff = addMajor(r, { scope: "in_diff", description: "regression" });
  const critical = add(r, { severity: "CRITICAL", lane: "codex", ...CLAIM, coverage: true, description: "critical" });
  const stakes = addMajor(r, { scope_kind: "stakes", coverage: true, description: "stake" });
  const gd = addMajor(r, { gate_defect: true, coverage: true, description: "gate defect" });
  const g = gate(r);
  assert.equal(g.fix_lock_cycle, true);
  for (const f of [cov, outside]) assert.ok(g.capped_non_blocking.some((d) => d.id === f.id && d.capped_reason === "fix_lock"), f.description);
  for (const f of [inDiff, critical, stakes, gd]) assert.ok(g.unadjudicated_must_fix.includes(f.id), f.description);
});

test("P-5.3 reconcile_review defers a capped MAJOR on a locked cycle and still refuses CRITICAL, stakes and gate defects", () => {
  const r = newRun();
  lock(r);
  reviewIn(r, "codex", [
    major({ local_id: "COV", coverage: true }),
    major({ local_id: "OUT", diff_scope: "OUTSIDE-DIFF" }),
    major({ local_id: "IN", diff_scope: "IN-DIFF" }),
    major({ local_id: "CRIT", severity: "CRITICAL", coverage: true }),
    major({ local_id: "STK", scope_kind: "stakes", coverage: true }),
    major({ local_id: "GD", gate_defect: true, coverage: true }),
  ]);
  reconcile(r, "codex", [{ local_id: "COV", disposition: "deferred", evidence: "known issue" }, { local_id: "OUT", disposition: "deferred", evidence: "known issue" }]);
  assert.throws(() => reconcile(r, "codex", [{ local_id: "IN", disposition: "deferred", evidence: "known issue" }]), /deferred only as a known issue/);
  assert.throws(() => reconcile(r, "codex", [{ local_id: "CRIT", disposition: "deferred", evidence: "known issue" }]), /deferred only as a known issue/);
  assert.throws(() => reconcile(r, "codex", [{ local_id: "STK", disposition: "deferred", evidence: "known issue" }]), /stakes finding: it cannot be deferred/);
  assert.throws(() => reconcile(r, "codex", [{ local_id: "GD", disposition: "deferred", evidence: "known issue" }]), /gate defect: it cannot be deferred/);
  const unlocked = newRun();
  reviewIn(unlocked, "codex", [major({ local_id: "COV", coverage: true })]);
  assert.throws(() => reconcile(unlocked, "codex", [{ local_id: "COV", disposition: "deferred", evidence: "known issue" }]), /deferred only as a known issue/);
});

test("P-5.3 ledger_add takes scope on a locked cycle with no plan diff, and only there", () => {
  const r = newRun();
  assert.throws(() => addMajor(r, { scope: "outside_diff" }), /drop scope/);
  lock(r);
  assert.equal(addMajor(r, { scope: "outside_diff" }).scope, "outside_diff");
});

test("P-6.1 capped findings skip adjudicate: next_action hands off to close_run, or record_wave_gate on a wave gate", () => {
  for (const waveGate of [false, true]) {
    const r = newRun({ lanes: [{ lane: "codex", role: "verify" }] });
    reviewIn(r, "codex", []);
    const capped = addMajor(r, { test_hardening: true });
    if (waveGate) patch(r, (s) => { s.gate_for = "i-wave-gate"; });
    const g = tools.gate_status.run({ run_id: r.run_id });
    assert.equal(g.gate, "OPEN", g.reasons.join("; "));
    assert.ok(g.capped_non_blocking.some((d) => d.id === capped.id));
    const next = tools.next_action.run({ run_id: r.run_id });
    assert.ok(!next.now.some((s) => s.tool === "adjudicate" || s.tool === "apply_consensus" || (s.tool === "assign_task" && s.args.kind === "attest")), JSON.stringify(next.now));
    assert.equal(next.now[0].tool, waveGate ? "record_wave_gate" : "close_run");

    const eligible = add(r, { severity: "MINOR", lane: "codex", description: "an ordinary MINOR" });
    assert.equal(tools.next_action.run({ run_id: r.run_id }).phase, "adjudicate", "an uncapped finding still needs adjudication");
    tools.adjudicate.run({ run_id: r.run_id, finding_id: eligible.id, disposition: "ADOPTED", evidence: "checked" });
    assert.ok(discretionaryFindings(stateOf(r), 5).some((d) => d.finding_id === eligible.id && d.disposition === "scheduled"));
  }
});

function argumentIn(r, findings) {
  const { a, rev } = assign(r, "codex");
  const mustFix = findings.filter((f) => ["CRITICAL", "MAJOR"].includes(f.severity)).length;
  fs.writeFileSync(a.output_file, mustFix ? `VERDICT: FIX-FIRST (${mustFix} must-fix)\n` : "VERDICT: SHIP\n");
  tools.record_result.run({ run_id: r.run_id, lane: "codex", review_result: review(rev, ...findings) });
  return stateOf(r).lanes.codex.results.at(-1).review_reconciliation;
}

test("P-2.1 record_result with review_result checks test_hardening on v1 and v0, with and without reachability_rules", () => {
  for (const review_contract_version of [1, 0]) for (const reachability of [false, true]) {
    const where = `v${review_contract_version} reachability=${reachability}`;
    for (const severity of ["MINOR", "NOTE"]) {
      const receipt = argumentIn(newRun({ reachability, review_contract_version }), [minorTH({ severity })]);
      assert.ok(receipt, `${where}: a review_result argument is receipt-checked`);
      assert.equal(receipt.error, undefined, `${where} ${severity}`);
      assert.equal(receipt.findings[0].test_hardening, true);
    }
    for (const [finding, pattern] of [
      [minorTH({ severity: "MAJOR", ...CLAIM }), /test_hardening finding is MINOR or NOTE/],
      [minorTH({ severity: "CRITICAL", ...CLAIM }), /test_hardening finding is MINOR or NOTE/],
      [minorTH({ severity: "MAJOR", gate_defect: true, ...CLAIM }), /never a gate defect/],
      [minorTH({ test_hardening: "yes" }), /test_hardening must be true or false/],
    ]) assert.match(argumentIn(newRun({ reachability, review_contract_version }), [finding])?.error ?? "", pattern, where);
    if (reachability) {
      const plain = argumentIn(newRun({ monotonic: false, reachability, review_contract_version }), [minorTH()]);
      assert.match(plain?.error ?? "", /D1: reachability required/, `${where}: no exemption without monotonic_gate`);
    }
  }
});

let runtimeRoot = null;
function runtimeRun(name, lanes = [{ lane: "codex", role: "verify" }, { lane: "claude", role: "verify" }]) {
  if (!runtimeRoot) {
    runtimeRoot = path.join(root, "runtime");
    fs.mkdirSync(runtimeRoot, { recursive: true });
    installFakeDocker(runtimeRoot, { exec: [{ when: "echo hardening: observed", stdout: "hardening: observed\n" }] });
  }
  const repo = makeRepo(runtimeRoot, `${name}-${++runs}`, { stateDir: process.env.REVIEW_TRACKER_STATE_DIR });
  const run = tools.create_run.run({ name, base_dir: repo, lanes, runtime: {}, confirmation_scope: "full", monotonic_gate: true });
  const prompt = path.join(runtimeRoot, `${path.basename(repo)}.prompt.md`);
  fs.writeFileSync(prompt, "review this\n");
  return { run, run_id: run.run_id, base: repo, prompt };
}
async function verifiedReceipt(run_id, claim) {
  const dep = await tools.start_deployment.run({ run_id });
  try {
    const got = await tools.run_claim_check.run({ run_id, deployment_id: dep.deployment_id, claim, service: "web", argv: ["echo", "hardening: observed"], expected: "hardening: observed", observation: "the check runs" });
    assert.equal(got.outcome, "verified");
    return got.evidence_id;
  } finally {
    await tools.stop_deployment.run({ run_id, deployment_id: dep.deployment_id });
  }
}

test("P-2.2 on a runtime run, unadjudicated and ADOPTED-on-a-verified-receipt capped findings report capped_non_blocking and leave the gate to the uncapped control", async () => {
  const r = runtimeRun("mono-runtime-status");
  const open = addMajor(r, { test_hardening: true, description: "open hardening" });
  const adopted = addMajor(r, { test_hardening: true, description: "adopted hardening" });
  const control = addMajor(r, { description: "production defect" });
  const adoptedReceipt = await verifiedReceipt(r.run_id, adopted.id);
  tools.adjudicate.run({ run_id: r.run_id, finding_id: adopted.id, disposition: "ADOPTED", evidence: adoptedReceipt });
  assert.equal(findingOf(r, adopted.id).runtime_disposition, adoptedReceipt);

  const g = tools.gate_status.run({ run_id: r.run_id });
  const claims = Object.fromEntries(g.runtime_claims.map((c) => [c.claim, c.status]));
  assert.equal(claims[open.id], "capped_non_blocking");
  assert.equal(claims[adopted.id], "capped_non_blocking");
  assert.equal(claims[control.id], "pending");
  assert.ok(!g.reasons.some((x) => x.includes(open.id) || x.includes(adopted.id)), g.reasons.join("; "));
  assert.ok(g.reasons.some((x) => x.includes(control.id)), "the uncapped control holds the gate");
});

test("P-6.1 on a runtime run next_action asks for no adjudication of a capped finding, only of the uncapped control", async () => {
  const r = runtimeRun("mono-runtime-next", [{ lane: "codex", role: "verify" }]);
  reviewIn(r, "codex", []);
  const capped = addMajor(r, { test_hardening: true });
  const steps = () => tools.next_action.run({ run_id: r.run_id }).now ?? [];
  const mentions = (id) => steps().some((s) => JSON.stringify(s.args ?? {}).includes(id));
  assert.ok(!mentions(capped.id), JSON.stringify(steps()));
  assert.ok(!steps().some((s) => s.tool === "adjudicate"), JSON.stringify(steps()));
  const control = addMajor(r, { description: "production defect" });
  assert.ok(mentions(control.id), JSON.stringify(steps()));
  assert.ok(!mentions(capped.id), JSON.stringify(steps()));
});

test("P-3.1 on a fix-locked cycle no coverage or test_hardening finding maps as new onto an IN-DIFF MAJOR, in either order", () => {
  const r = newRun();
  lock(r);
  reviewIn(r, "codex", [
    major({ local_id: "COV", coverage: true, diff_scope: "OUTSIDE-DIFF" }),
    minorCov({ local_id: "MCOV" }),
    minorTH({ local_id: "TH" }),
    major({ local_id: "P1", description: "a production regression", diff_scope: "IN-DIFF" }),
  ]);
  const prod = addMajor(r, { scope: "in_diff" });
  for (const local of ["COV", "MCOV", "TH"])
    unchanged(r, () => reconcile(r, "codex", [{ local_id: local, disposition: "new", finding_id: prod.id, evidence: "same", ...(local === "COV" ? {} : { downgrade_evidence: "EDGE" }) }]));
  const covEntry = addMajor(r, { coverage: true, scope: "outside_diff", description: "a coverage entry" });
  unchanged(r, () => reconcile(r, "codex", [{ local_id: "P1", disposition: "new", finding_id: covEntry.id, evidence: "same" }]));
  const g = gate(r);
  assert.ok(g.unadjudicated_must_fix.includes(prod.id));
  assert.equal(g.gate, "HELD");
});

test("P-3.1 test_hardening is never copied onto an entry from an earlier cycle", () => {
  const r = newRun({ lanes: [{ lane: "codex", role: "verify" }] });
  reviewIn(r, "codex", []);
  const old = add(r, { severity: "MINOR", lane: "codex", description: "an earlier MINOR" });
  tools.next_cycle.run({ run_id: r.run_id, force: true });
  assert.equal(stateOf(r).cycle, 2);
  reviewIn(r, "codex", [minorTH()]);
  reconcile(r, "codex", [{ local_id: "D1", disposition: "new", finding_id: old.id, evidence: "hardening" }]);
  assert.notEqual(findingOf(r, old.id).test_hardening, true);
});

test("P-3.1 a repair of an errored receipt cannot drop a stakes finding's classification", () => {
  const r = newRun();
  const { a, rev } = assign(r, "codex");
  const stake = major({ scope_kind: "stakes" });
  fs.writeFileSync(a.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify(review(rev, stake))}\nVERDICT: SHIP\n`);
  tools.record_result.run({ run_id: r.run_id, lane: "codex" });
  const errored = stateOf(r).lanes.codex.results.at(-1).review_reconciliation;
  assert.match(errored.error, /differs from structured finding count/);
  assert.deepEqual(errored.stakes_findings, [{ local_id: "D1", severity: "MAJOR" }]);
  for (const replacement of [major({ scope_kind: "requirement" }), major({ scope_kind: "stakes", severity: "MINOR" }), major({ local_id: "D2", scope_kind: "stakes" })])
    unchanged(r, () => reconcile(r, "codex", [], { review_result: review(rev, replacement), count_mismatch_evidence: "the structured list is complete" }), /stakes finding in the returned review/);
  reconcile(r, "codex", [], { review_result: review(rev, stake), count_mismatch_evidence: "the structured list is complete" });
  assert.equal(stateOf(r).lanes.codex.results.at(-1).review_reconciliation.error, undefined);
  const plain = newRun({ monotonic: false });
  const p = assign(plain, "codex");
  fs.writeFileSync(p.a.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify(review(p.rev, stake))}\nVERDICT: SHIP\n`);
  tools.record_result.run({ run_id: plain.run_id, lane: "codex" });
  reconcile(plain, "codex", [], { review_result: review(p.rev, major()), count_mismatch_evidence: "complete" });
});

const TEST_HARDENING_DIRECTIVE = "- Test hardening: a critique whose only claim is that a hypothetical wrong implementation could still pass a test that already passes and is not vacuous (it runs, and it asserts the behaviour), with no defect in what the shipped production code does and no gate defect, is marked test_hardening: true. It is capped at MINOR (MINOR or NOTE, never CRITICAL or MAJOR): it does not hold the gate and ships as a known issue. It needs no reachability and never carries gate_defect: true.";

test("P-2.1 monotonicGate renders the test_hardening severity ceiling, reachability exemption and gate_defect incompatibility as one directive", () => {
  for (const stage of ["ralplan", "gate", "pr"])
    for (const role of ["verify", "discover", "attack"])
      for (const reachability of [false, true])
        for (const fixOnly of [false, true]) {
          const lines = reviewSkeleton({ stage, role, reachability, monotonicGate: true, fixOnly }).split("\n");
          const rules = lines.filter((line) => line.startsWith("- Test hardening:"));
          assert.deepEqual(rules, [TEST_HARDENING_DIRECTIVE], `${stage}/${role} reachability=${reachability} fixOnly=${fixOnly}`);
        }
});

test("P-2.1 create_run cycle-1 skeletons render the test_hardening severity ceiling, reachability exemption and gate_defect incompatibility", () => {
  const lanes = [{ lane: "codex", role: "verify" }, { lane: "claude", role: "discover" }];
  for (const stage of ["ralplan", "gate"])
    for (const reachability of [false, true]) {
      const { run } = newRun({ skeleton_stage: stage, reachability, lanes });
      for (const [name, l] of Object.entries(run.lanes)) {
        const rules = l.prompt_skeleton.split("\n").filter((line) => line.startsWith("- Test hardening:"));
        assert.deepEqual(rules, [TEST_HARDENING_DIRECTIVE], `${stage}/${name} reachability=${reachability}`);
      }
    }
  const r = newRun();
  const skeleton = assign(r).a.prompt_skeleton ?? fs.readFileSync(path.join(r.base, "review-run", r.run_id, "c1", "skeletons", "codex.md"), "utf8");
  assert.deepEqual(skeleton.split("\n").filter((line) => line.startsWith("- Test hardening:")), [TEST_HARDENING_DIRECTIVE]);
});

test("P-3.2 link_duplicate of a test_hardening or coverage report and a blocking MAJOR keeps the defect must-fix in either direction", () => {
  for (const kind of [{ test_hardening: true }, { coverage: true }]) for (const locked of [false, true]) {
    const where = `${JSON.stringify(kind)} locked=${locked}`;
    const r = newRun();
    if (locked) lock(r);
    const inDiff = locked ? { scope: "in_diff" } : {};
    const prodRoot = addMajor(r, { ...inDiff, description: "production defect, kind merged in" });
    const kindMember = addMajor(r, { lane: "claude", ...kind, description: "kind report merged into production" });
    tools.link_duplicate.run({ run_id: r.run_id, finding_id: kindMember.id, duplicate_of: prodRoot.id });
    const kindRoot = addMajor(r, { ...kind, description: "kind report, production merged in" });
    const prodMember = addMajor(r, { lane: "claude", ...inDiff, description: "production defect merged into kind" });
    tools.link_duplicate.run({ run_id: r.run_id, finding_id: prodMember.id, duplicate_of: kindRoot.id });
    assert.equal(findingOf(r, kindMember.id).merged_into, prodRoot.id, where);
    assert.equal(findingOf(r, prodMember.id).merged_into, kindRoot.id, where);
    const g = gate(r);
    for (const id of [prodRoot.id, kindRoot.id]) {
      assert.ok(g.unadjudicated_must_fix.includes(id), `${where}: ${id} stays must-fix`);
      assert.ok(!(g.capped_non_blocking ?? []).some((d) => d.id === id), `${where}: ${id} is not capped`);
    }
    assert.equal(g.gate, "HELD", where);
  }
});

test("P-3.2 link_duplicate of a test_hardening or coverage report and a blocking CRITICAL keeps the defect must-fix in either direction", () => {
  for (const kind of [{ test_hardening: true, severity: "MINOR" }, { coverage: true, severity: "MAJOR" }]) {
    const where = JSON.stringify(kind);
    const r = newRun();
    const prodRoot = add(r, { severity: "CRITICAL", lane: "codex", ...CLAIM, description: "critical production defect, kind merged in" });
    const kindMember = add(r, { lane: "claude", ...CLAIM, ...kind, description: "kind report merged into critical" });
    tools.link_duplicate.run({ run_id: r.run_id, finding_id: kindMember.id, duplicate_of: prodRoot.id });
    const kindRoot = add(r, { lane: "codex", ...CLAIM, ...kind, description: "kind report, critical merged in" });
    const prodMember = add(r, { severity: "CRITICAL", lane: "claude", ...CLAIM, description: "critical production defect merged into kind" });
    tools.link_duplicate.run({ run_id: r.run_id, finding_id: prodMember.id, duplicate_of: kindRoot.id });
    assert.equal(findingOf(r, kindMember.id).merged_into, prodRoot.id, where);
    assert.equal(findingOf(r, prodMember.id).merged_into, kindRoot.id, where);
    const g = gate(r);
    for (const id of [prodRoot.id, kindRoot.id]) {
      assert.equal(defectOf(stateOf(r), id).severity, "CRITICAL", `${where}: ${id} keeps the CRITICAL severity`);
      assert.ok(g.unadjudicated_must_fix.includes(id), `${where}: ${id} stays must-fix`);
      assert.ok(!(g.capped_non_blocking ?? []).some((d) => d.id === id), `${where}: ${id} is not capped`);
    }
    assert.equal(g.gate, "HELD", where);
  }
});

test("P-2.1 the SPEC_FLOW_REVIEW fallback persists a NOTE test_hardening receipt and repairs an errored receipt to NOTE on v1 and v0", () => {
  for (const review_contract_version of [1, 0]) for (const reachability of [false, true]) {
    const where = `v${review_contract_version} reachability=${reachability}`;
    const ok = newRun({ reachability, review_contract_version });
    const { receipt: note } = reviewIn(ok, "codex", [minorTH({ severity: "NOTE" })]);
    assert.ok(note, `${where}: a handed-in NOTE review is receipt-checked`);
    assert.equal(note.error, undefined, where);
    assert.equal(note.findings.length, 1, where);
    assert.equal(note.findings[0].severity, "NOTE", where);
    assert.equal(note.findings[0].test_hardening, true, where);
    const persisted = stateOf(ok).lanes.codex.results.at(-1).review_reconciliation;
    assert.equal(persisted.error, undefined, where);
    assert.equal(persisted.findings[0].severity, "NOTE", where);
    assert.equal(persisted.findings[0].test_hardening, true, where);

    const bad = newRun({ reachability, review_contract_version });
    const { receipt, rev } = reviewIn(bad, "codex", [minorTH({ severity: "MAJOR", ...CLAIM })]);
    assert.match(receipt?.error ?? "", /test_hardening finding is MINOR or NOTE/, where);
    const entry = add(bad, { severity: "NOTE", lane: "codex", test_hardening: true });
    const resolutions = [{ local_id: "D1", disposition: "new", finding_id: entry.id, evidence: "new" }];
    const repaired = reconcile(bad, "codex", resolutions, { review_result: review(rev, minorTH({ severity: "NOTE" })), count_mismatch_evidence: "the hardening note is NOTE" });
    assert.deepEqual(repaired.pending, [], where);
    const fixed = stateOf(bad).lanes.codex.results.at(-1).review_reconciliation;
    assert.equal(fixed.error, undefined, where);
    assert.equal(fixed.findings[0].severity, "NOTE", where);
    assert.equal(fixed.findings[0].test_hardening, true, where);
    assert.equal(fixed.resolutions.D1.finding_id, entry.id, where);
    assert.equal(findingOf(bad, entry.id).test_hardening, true, where);
  }
});

test("P-3.1 a test_hardening or coverage local finding never maps as new onto a CRITICAL entry, open or fix-locked", () => {
  for (const locked of [false, true]) {
    const r = newRun();
    if (locked) lock(r);
    const { receipt } = reviewIn(r, "codex", [
      minorTH({ local_id: "TH" }),
      minorTH({ local_id: "THN", severity: "NOTE" }),
      minorCov({ local_id: "COV" }),
      minorCov({ local_id: "COVN", severity: "NOTE" }),
      major({ local_id: "MCOV", coverage: true, description: "a MAJOR coverage gap" }),
    ]);
    assert.ok(receipt, `locked=${locked}: the review is receipt-checked`);
    assert.equal(receipt.error, undefined, `locked=${locked}`);
    assert.deepEqual(receipt.findings.map((x) => x.local_id), ["TH", "THN", "COV", "COVN", "MCOV"], `locked=${locked}`);
    const critical = (extra) => add(r, { severity: "CRITICAL", lane: "codex", ...CLAIM, ...(locked ? { scope: "in_diff" } : {}), ...extra });
    const prod = critical({ description: "critical production defect" });
    const gd = critical({ gate_defect: true, description: "the check ran no test" });
    const stakes = critical({ scope_kind: "stakes", description: "a critical stake" });
    const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const targets = [[prod, "a CRITICAL finding"], [gd, "a gate defect"], [stakes, "a stakes finding"]];
    const refusal = (local, target, label) => {
      if (local.startsWith("TH")) return new RegExp(`\\b${literal(`${local} is test_hardening: it cannot become ${target.id}, ${label} `)}`);
      if (target === prod) return new RegExp(`\\b${literal(`${local} is a ${{ COV: "MINOR", COVN: "NOTE", MCOV: "MAJOR" }[local]} coverage finding: it cannot become ${target.id}, a CRITICAL finding `)}`);
      return new RegExp(`\\b${literal(`${local} is a coverage finding: it cannot become ${target.id}, ${label} it does not share. Fix: `)}[^\n]*ledger_add `);
    };
    for (const local of ["TH", "THN", "COV", "COVN", "MCOV"]) for (const [target, label] of targets) {
      const refused = refusal(local, target, label);
      unchanged(r, () => reconcile(r, "codex", [{ local_id: local, disposition: "new", finding_id: target.id, evidence: "same defect" }]), refused);
      unchanged(r, () => reconcile(r, "codex", [{ local_id: local, disposition: "new", finding_id: target.id, evidence: "same defect", downgrade_evidence: "EDGE" }]), refused);
    }
    const g = gate(r);
    for (const target of [prod, gd, stakes]) {
      assert.equal(findingOf(r, target.id).test_hardening, undefined, `locked=${locked} ${target.id}`);
      assert.notEqual(findingOf(r, target.id).coverage, true, `locked=${locked} ${target.id}`);
      assert.ok(g.unadjudicated_must_fix.includes(target.id), `locked=${locked}: ${target.id} stays must-fix`);
      assert.ok(!(g.capped_non_blocking ?? []).some((d) => d.id === target.id), `locked=${locked}: ${target.id} is not capped`);
    }
    assert.equal(g.gate, "HELD");
  }
});
