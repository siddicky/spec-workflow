// A run created with reachability_rules refuses to adopt a CRITICAL/MAJOR whose only new receipt is a static code
// check: a command that only inspects code (grep, sed), whatever level the receipt declares. A receipt that runs the
// entry point (a curl call) adopts it, a MINOR adopts on any receipt, and a run without the flag adopts as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, installFakeDocker, read } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-reach-static-refusal-");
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

const E_5CCCD496_ARGV = ["sh", "-c", "cd /app;f=$(sed -n '/export async function findMemberThreadCore/,/^}/p' messaging/member-start.ts);u=$(printf '%s' \"$f\" | grep -c 'viewPricesFor(deps, \\[req.userId\\])');g=$(printf '%s' \"$f\" | grep -ciE 'role|isFan|fanSide');echo \"find price reads by target id: $u; caller-role gates: $g\""];
const STATIC_LINE = "find price reads by target id: 1; caller-role gates: 0";
const CURL_ARGV = ["curl", "-s", "http://localhost:4000/x"];
const CURL_LINE = "price shown: 900";
installFakeDocker(root, {
  exec: [
    { when: "findMemberThreadCore", stdout: `${STATIC_LINE}\n` },
    { when: "curl -s http://localhost:4000/x", stdout: `${CURL_LINE}\n` },
  ],
});
const CLAIM = { scope_kind: "requirement", scope_ref: "AC-7 / P-7.2", trigger: "a member opens a thread", consequence: "the wrong price is shown", evidence: "messaging/member-start.ts" };

let runs = 0;
async function reviewRun({ flag }) {
  const name = `reach-${++runs}`;
  const repo = makeRepo(root, name, { stateDir });
  return tools.create_run.run({
    name, base_dir: repo, lanes: ["codex", "claude-blind"], runtime: {}, confirmation_scope: "full",
    ...(flag === undefined ? {} : { reachability_rules: flag }),
  });
}

async function receipt(run_id, claim, argv, expected, extra = {}) {
  const dep = await tools.start_deployment.run({ run_id });
  try {
    const got = await tools.run_claim_check.run({ run_id, deployment_id: dep.deployment_id, claim, service: "web", argv, expected, observation: "fixture check", ...extra });
    assert.equal(got.outcome, "verified");
    return got.evidence_id;
  } finally {
    await tools.stop_deployment.run({ run_id, deployment_id: dep.deployment_id });
  }
}
const staticReceiptFor = (run_id, claim) => receipt(run_id, claim, E_5CCCD496_ARGV, STATIC_LINE, { level: "unit" });
const curlReceiptFor = (run_id, claim) => receipt(run_id, claim, CURL_ARGV, CURL_LINE);
const findingOf = (run_id, id) => read(tools.get_run.run({ run_id }).tracker_file).findings.find((f) => f.id === id);
const addFinding = (run_id, severity, extra = {}) =>
  tools.ledger_add.run({ run_id, severity, description: `${severity} fixture finding`, lane: "codex", ...CLAIM, ...extra });
const refusal = (fn) => {
  try { fn(); } catch (e) { return String(e.message); }
  throw new Error("the adoption was not refused");
};

test("P-2.1 a MAJOR adopted on a static receipt labelled unit is refused on a flagged run (also after a dismissal), and stays unadjudicated", async () => {
  const { run_id } = await reviewRun({ flag: true });
  const finding = await addFinding(run_id, "MAJOR");
  const evidenceId = await staticReceiptFor(run_id, finding.id);
  const message = refusal(() => tools.adjudicate.run({ run_id, finding_id: finding.id, disposition: "ADOPTED", evidence: evidenceId }));
  assert.ok(message.includes(evidenceId), message);
  assert.ok(message.includes(finding.id), message);
  assert.ok(message.includes("MAJOR"), message);
  for (const words of ["static code check", "test run", "as the stated caller"]) assert.ok(message.includes(words), `${words}: ${message}`);
  const after = findingOf(run_id, finding.id);
  assert.equal(after.disposition, null);
  assert.equal(after.runtime_disposition ?? null, null);

  const ruledOut = await addFinding(run_id, "MAJOR");
  tools.adjudicate.run({ run_id, finding_id: ruledOut.id, disposition: "ADJUDICATED-INVALID", user_decision: "AC-7 covers the detail view only" });
  const freshId = await staticReceiptFor(run_id, ruledOut.id);
  const again = refusal(() => tools.adjudicate.run({ run_id, finding_id: ruledOut.id, disposition: "ADOPTED", evidence: freshId, force: true, note: "the user changed their mind" }));
  assert.ok(again.startsWith(`${ruledOut.id} is a MAJOR adopted on ${freshId} only, a static code check`), again);
  assert.equal(findingOf(run_id, ruledOut.id).disposition, "ADJUDICATED-INVALID");
});

test("P-2.2 the same MAJOR cited with a curl receipt is ADOPTED on that receipt", async () => {
  const { run_id } = await reviewRun({ flag: true });
  const finding = await addFinding(run_id, "MAJOR");
  const refusedId = await staticReceiptFor(run_id, finding.id);
  refusal(() => tools.adjudicate.run({ run_id, finding_id: finding.id, disposition: "ADOPTED", evidence: refusedId }));
  const evidenceId = await curlReceiptFor(run_id, finding.id);
  tools.adjudicate.run({ run_id, finding_id: finding.id, disposition: "ADOPTED", evidence: evidenceId });
  const after = findingOf(run_id, finding.id);
  assert.equal(after.disposition, "ADOPTED");
  assert.equal(after.runtime_disposition, evidenceId);
});

test("P-2.3 create_run stores reachability_rules and shows it; a run without it adopts on the static receipt", async () => {
  const flagged = await reviewRun({ flag: true });
  assert.equal(flagged.reachability_rules, true);
  assert.equal(tools.get_run.run({ run_id: flagged.run_id }).reachability_rules, true);
  assert.equal(tools.status.run({ run_id: flagged.run_id }).reachability_rules, true);

  for (const flag of [undefined, false]) {
    const plain = await reviewRun({ flag });
    assert.notEqual(plain.reachability_rules, true);
    assert.notEqual(tools.get_run.run({ run_id: plain.run_id }).reachability_rules, true);
    assert.notEqual(tools.status.run({ run_id: plain.run_id }).reachability_rules, true);
    const finding = await addFinding(plain.run_id, "MAJOR");
    const evidenceId = await staticReceiptFor(plain.run_id, finding.id);
    tools.adjudicate.run({ run_id: plain.run_id, finding_id: finding.id, disposition: "ADOPTED", evidence: evidenceId });
    const after = findingOf(plain.run_id, finding.id);
    assert.equal(after.disposition, "ADOPTED");
    assert.equal(after.runtime_disposition, evidenceId);
  }
  await assert.rejects(reviewRun({ flag: "yes" }), /reachability_rules must be a boolean/);
});

test("P-2.4 a CRITICAL on the static receipt is refused like the MAJOR; a MINOR on it is ADOPTED", async () => {
  const { run_id } = await reviewRun({ flag: true });
  const critical = await addFinding(run_id, "CRITICAL");
  const criticalReceipt = await staticReceiptFor(run_id, critical.id);
  const message = refusal(() => tools.adjudicate.run({ run_id, finding_id: critical.id, disposition: "ADOPTED", evidence: criticalReceipt }));
  assert.ok(message.startsWith(`${critical.id} is a CRITICAL adopted on ${criticalReceipt} only, a static code check`), message);
  assert.equal(findingOf(run_id, critical.id).disposition, null);

  const minor = await addFinding(run_id, "MINOR");
  const minorReceipt = await staticReceiptFor(run_id, minor.id);
  tools.adjudicate.run({ run_id, finding_id: minor.id, disposition: "ADOPTED", evidence: minorReceipt });
  const after = findingOf(run_id, minor.id);
  assert.equal(after.disposition, "ADOPTED");
  assert.equal(after.runtime_disposition, minorReceipt);
});
