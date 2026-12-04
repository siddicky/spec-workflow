// accept_fix: the operator's acceptance of a landed fix stands in for a lane's FIXED attestation where no receipt
// can be shown for the gated head (a fix that landed and was verified in an earlier cycle, carried into this one).
// It is recorded as an attestation of lane `operator`, and the gate then reads the finding as resolved: it leaves
// unresolved_must_fix and the "OrbStack evidence pending" reason, is listed under operator_accepted_fixes, and
// close_run keeps that list. A report recorded after the acceptance reopens the defect. Nothing else qualifies:
// an unadopted finding, a finding with no landed fix, and a finding reported again after its fix are refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers, read, write, receiptsOf } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-accept-fix-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, {
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(HERE, "..", "companions"),
});
const { tools } = await import("../server/review-tracker.mjs");
const CLAIMS = claimsOf({ steps: 1 });
const dock = installFakeDocker(root, { exec: execRules([...CLAIMS, "P-1.1"]) });
const D = drivers(tools);
const RULING = "If they landed then let through without the receipts";
const CLAIM = { scope_kind: "requirement", scope_ref: "AC-1", trigger: "GET /", consequence: "wrong body", evidence: "fixture" };
const stateOf = (gateId) => read(tools.get_run.run({ run_id: gateId }).tracker_file);
const gateRunReceipts = (gateId) => receiptsOf(stateDir, gateId).length;

// a build whose wave gate adopted a MAJOR finding on a baseline receipt: the fixture of gate-finding-check-claim
async function gateWithAdoptedFinding(name) {
  const repo = makeRepo(root, name, { stateDir });
  const run = await createNewRulesBuild(tools, root, { name, repo, plan_opts: { steps: 1 } });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await D.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await D.attest(run, lane.lane_id, "T-1");
  await D.merge(run);
  const gateId = (await D.call("open_wave_gate", { run_id: run.run_id })).gate_run_id;
  const finding = await D.call("ledger_add", { run_id: gateId, severity: "MAJOR", description: "fixture finding", ...CLAIM });
  dock.setControl({ exec: execRules([...CLAIMS, "P-1.1", finding.id]) });
  const dep = await tools.start_deployment.run({ run_id: gateId });
  const baseline = await tools.run_claim_check.run({ run_id: gateId, deployment_id: dep.deployment_id, claim: finding.id, service: "web",
    argv: ["echo", `${finding.id}: ok`], expected: `${finding.id}: ok`, observation: "baseline" });
  await tools.stop_deployment.run({ run_id: gateId, deployment_id: dep.deployment_id });
  await D.call("adjudicate", { run_id: gateId, finding_id: finding.id, disposition: "ADOPTED", evidence: baseline.evidence_id });
  return { run, gateId, finding };
}

// the fix landed in an earlier cycle and was attested FIXED there (a carried fix: no receipt for the head gated now).
// The earlier cycle's attestation is written into the state as a carried run holds it: `attest` itself refuses a
// snapshot other than the gated one, which is the rule this fixture stands outside of.
function fixLandedEarlier(gateId, finding) {
  const state = stateOf(gateId);
  const f = state.findings.find((x) => x.id === finding.id);
  const seq = () => ++state.event_seq;
  f.cycle_fixed = 1;
  f.adjudicated_seq = seq();
  (f.fix_log ??= []).push({ seq: seq(), cycle: 1 });
  f.attestations.push({ lane: Object.keys(state.lanes)[0], stance: "FIXED", evidence: "attested on the cycle 1 revision", snapshot: "1".repeat(40), cycle: 1, ts: "2026-01-01T00:00:00.000Z", seq: seq() });
  write(tools.get_run.run({ run_id: gateId }).tracker_file, state);
}

// the defect is reported again in a later review: a new finding by another lane, on its own verified receipt (a
// runtime run evidences a re-report), linked into the first as its duplicate. The fix then did not hold.
async function reportAgain(gateId, finding) {
  const lane = Object.keys(stateOf(gateId).lanes).find((n) => n !== finding.lane);
  const again = await D.call("ledger_add", { run_id: gateId, severity: "MAJOR", description: "still wrong", ...CLAIM, lane });
  dock.setControl({ exec: execRules([...CLAIMS, "P-1.1", finding.id, again.id]) });
  const dep = await tools.start_deployment.run({ run_id: gateId });
  const receipt = await tools.run_claim_check.run({ run_id: gateId, deployment_id: dep.deployment_id, claim: again.id, service: "web",
    argv: ["echo", `${again.id}: ok`], expected: `${again.id}: ok`, observation: "reported again" });
  await tools.stop_deployment.run({ run_id: gateId, deployment_id: dep.deployment_id });
  assert.equal(receipt.outcome, "verified");
  return D.call("link_duplicate", { run_id: gateId, finding_id: again.id, duplicate_of: finding.id, evidence: receipt.evidence_id });
}

test("a landed fix the operator accepts leaves the gate's holds and is listed as accepted on the ruling", async () => {
  const { gateId, finding } = await gateWithAdoptedFinding("accepted");
  fixLandedEarlier(gateId, finding);
  const receiptsBefore = gateRunReceipts(gateId);
  const attsBeforeList = stateOf(gateId).findings.find((f) => f.id === finding.id).attestations.filter((a) => a.lane !== "operator");
  const attsBefore = stateOf(gateId).findings.find((f) => f.id === finding.id).attestations.length;
  // A fix attested in an earlier cycle satisfies the finding-level rule, but a runtime run still holds on its claim:
  // no receipt for the gated head exists or can be replayed, so the claim reads blocked and the gate stays HELD.
  const before = await D.call("gate_status", { run_id: gateId });
  assert.equal(before.gate, "HELD");
  assert.ok(!before.unresolved_must_fix.some((r) => r.startsWith(`${finding.id}(`)), `before: the finding-level rule is satisfied (${before.unresolved_must_fix.join("; ")})`);
  const pending = before.reasons.find((r) => r.startsWith("OrbStack evidence pending for "));
  assert.ok(pending && pending.includes(finding.id), `before: the finding's evidence is pending (${before.reasons.join("; ")})`);
  assert.equal(before.runtime_claims.find((c) => c.claim === finding.id).status, "blocked");
  assert.equal(before.operator_accepted_fixes.length, 0);

  const got = await D.call("accept_fix", { run_id: gateId, finding_id: finding.id, operator_decision: RULING });
  assert.equal(got.finding_id, finding.id);
  assert.equal(got.disposition, "ADOPTED");
  assert.equal(got.resolved, true);
  assert.equal(got.operator_decision, RULING);
  assert.equal(got.fix_cycle, 1);
  assert.ok(Number.isInteger(got.accepted_in_cycle) && got.accepted_in_cycle >= 1);

  const after = await D.call("gate_status", { run_id: gateId });
  assert.ok(!after.unresolved_must_fix.some((r) => r.startsWith(`${finding.id}(`)), `after: ${finding.id} is resolved (${after.unresolved_must_fix.join("; ")})`);
  assert.ok(!after.reasons.some((r) => r.includes(finding.id)), `after: no reason names the finding (${after.reasons.join("; ")})`);
  // the gate's own lane quorum is outside this test: the finding contributes no reason once accepted
  assert.deepEqual(after.reasons.filter((r) => !r.startsWith("voting lanes not final")), []);
  const listed = after.operator_accepted_fixes.find((x) => x.id === finding.id);
  assert.ok(listed, "the finding is listed under operator_accepted_fixes");
  assert.deepEqual(
    { severity: listed.severity, fix: listed.fix, accepted_in_cycle: listed.accepted_in_cycle, decision: listed.decision },
    { severity: "MAJOR", fix: "cycle 1", accepted_in_cycle: got.accepted_in_cycle, decision: RULING },
  );
  const claim = after.runtime_claims.find((c) => c.claim === finding.id);
  assert.equal(claim.status, "user_decision");
  assert.equal(claim.evidence_id, null);
  assert.ok(after.warnings.some((w) => w.includes("fixes accepted on the operator's ruling") && w.includes(finding.id)), "the gate warns that a fix stands on a ruling");
  // recorded as the operator's attestation only: no lane's verdict, no new receipt
  const atts = stateOf(gateId).findings.find((f) => f.id === finding.id).attestations;
  const accepted = atts.filter((a) => a.lane === "operator");
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].stance, "FIXED");
  assert.equal(accepted[0].grade, "operator");
  assert.equal(accepted[0].cycle, got.accepted_in_cycle);
  assert.equal(atts.length, attsBefore + 1, "exactly one attestation was added");
  assert.deepEqual(atts.filter((a) => a.lane !== "operator"), attsBeforeList, "no lane's attestation was added or changed");
  assert.equal(gateRunReceipts(gateId), receiptsBefore, "accept_fix takes no receipt");
});

test("nothing else qualifies: an unadopted finding, one with no landed fix, and one reported again after its fix are refused", async () => {
  const { gateId, finding } = await gateWithAdoptedFinding("refused");
  // adopted, but no fix has landed: cycle_fixed is unset
  assert.throws(() => tools.accept_fix.run({ run_id: gateId, finding_id: finding.id, operator_decision: RULING }), /has no landed fix/);
  fixLandedEarlier(gateId, finding);
  // the fix landed, then the defect was reported again: the fix did not hold
  await reportAgain(gateId, finding);
  assert.throws(() => tools.accept_fix.run({ run_id: gateId, finding_id: finding.id, operator_decision: RULING }), /was reported again after its fix/);
  const held = await D.call("gate_status", { run_id: gateId });
  assert.equal(held.gate, "HELD");
  assert.equal(held.operator_accepted_fixes.length, 0);
  assert.ok(!stateOf(gateId).findings.find((f) => f.id === finding.id).attestations.some((a) => a.lane === "operator"), "a refused call records nothing");
  // a finding nobody adopted
  const fresh = await D.call("ledger_add", { run_id: gateId, severity: "MAJOR", description: "never adopted", ...CLAIM });
  assert.throws(() => tools.accept_fix.run({ run_id: gateId, finding_id: fresh.id, operator_decision: RULING }), /only an ADOPTED finding's fix can be accepted/);
  // the ruling is required
  assert.throws(() => tools.accept_fix.run({ run_id: gateId, finding_id: finding.id }), /operator_decision/);
});

test("a report recorded after the acceptance reopens the finding: it holds the gate again and is no longer listed", async () => {
  const { gateId, finding } = await gateWithAdoptedFinding("reopened");
  fixLandedEarlier(gateId, finding);
  await D.call("accept_fix", { run_id: gateId, finding_id: finding.id, operator_decision: RULING });
  const open = await D.call("gate_status", { run_id: gateId });
  assert.ok(!open.unresolved_must_fix.some((r) => r.startsWith(`${finding.id}(`)));
  assert.equal(open.operator_accepted_fixes.length, 1);

  await reportAgain(gateId, finding);
  const reopened = await D.call("gate_status", { run_id: gateId });
  assert.ok(reopened.unresolved_must_fix.some((r) => r.startsWith(`${finding.id}(`)), "the finding holds the gate again");
  assert.equal(reopened.operator_accepted_fixes.length, 0, "an acceptance a later report undid is no longer listed");
  assert.throws(() => tools.accept_fix.run({ run_id: gateId, finding_id: finding.id, operator_decision: RULING }), /was reported again after its fix/);
});
