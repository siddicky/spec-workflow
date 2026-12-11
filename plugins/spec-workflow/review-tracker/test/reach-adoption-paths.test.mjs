// On a run created with reachability_rules, every adoption path other than a CRITICAL/MAJOR behaviour finding on a
// new static-only receipt behaves as before: a test run, a gate defect, a coverage finding (labelled by its own
// ledger_add or its own lane's structured finding), a pin binding, an operator ruling, accept_fix and the re-adoption of
// an adopted finding on its existing receipt after the review target moves. A coverage or gate-defect label on one
// report never exempts another lane's behaviour report on the same defect.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, installFakeDocker, read, write, planText } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-reach-adoption-paths-");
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

const STATIC = {
  argv: ["sh", "-c", "cd /app;f=$(sed -n '/export async function syncApply/,/^}/p' sync/apply.test.ts);n=$(printf '%s' \"$f\" | grep -c 'syncApplyMs');echo \"syncApplyMs assertions: $n\""],
  line: "syncApplyMs assertions: 0",
};
const GREP_COUNT = { argv: ["sh", "-c", "n=$(grep -c it test/a.test.mjs); echo \"assertions: $n\""], line: "assertions: 0" };
const NODE_TEST = { argv: ["node", "--test", "a.test.mjs"], line: "# observed price for a fan: 900", output: "ok 1 - price for a fan\n# observed price for a fan: 900\n# tests 1\n# pass 1\n# fail 0\n" };
const CURL = { argv: ["curl", "-s", "http://localhost:4000/x"], line: "price shown: 900" };
installFakeDocker(root, {
  exec: [
    { when: "syncApplyMs", stdout: `${STATIC.line}\n` },
    { when: "grep -c it test/a.test.mjs", stdout: `${GREP_COUNT.line}\n` },
    { when: "node --test a.test.mjs", stdout: NODE_TEST.output },
    { when: "curl -s http://localhost:4000/x", stdout: `${CURL.line}\n` },
  ],
});
const CLAIM = { scope_kind: "requirement", scope_ref: "AC-2 / P-2.15", trigger: "a sync applies a change", consequence: "syncApplyMs is never checked", evidence: "sync/apply.test.ts" };
const STATIC_REFUSAL = /is a MAJOR adopted on E-[0-9a-f]+ only, a static code check/;

let runs = 0;
async function flaggedRun(extra = {}) {
  const name = `reach-paths-${++runs}`;
  const repo = makeRepo(root, name, { stateDir });
  return tools.create_run.run({ name, base_dir: repo, lanes: ["codex", "claude-blind"], runtime: {}, confirmation_scope: "full", reachability_rules: true, ...extra(repo) });
}
const plain = () => ({});

async function receipt(run_id, claim, { argv, line }) {
  const dep = await tools.start_deployment.run({ run_id });
  try {
    const got = await tools.run_claim_check.run({ run_id, deployment_id: dep.deployment_id, claim, service: "web", argv, expected: line, observation: "fixture check", level: "unit" });
    assert.equal(got.outcome, "verified");
    return got.evidence_id;
  } finally {
    await tools.stop_deployment.run({ run_id, deployment_id: dep.deployment_id });
  }
}
const stateOf = (run_id) => read(tools.get_run.run({ run_id }).tracker_file);
const findingOf = (run_id, id) => stateOf(run_id).findings.find((f) => f.id === id);
const addFinding = (run_id, extra = {}) =>
  tools.ledger_add.run({ run_id, severity: "MAJOR", description: "the P-2.15 test does not pin syncApplyMs", lane: "codex", ...CLAIM, ...extra });
const adopt = (run_id, finding_id, evidence, extra = {}) => tools.adjudicate.run({ run_id, finding_id, disposition: "ADOPTED", evidence, ...extra });
function assertAdopted(run_id, id, evidenceId) {
  const f = findingOf(run_id, id);
  assert.equal(f.disposition, "ADOPTED");
  assert.equal(f.runtime_disposition, evidenceId);
}

async function laneReturns(run_id, lane, fields) {
  const prompt = path.join(root, `prompt-${run_id}-${lane}.md`);
  fs.writeFileSync(prompt, "review");
  const task = await tools.assign_task.run({ run_id, lane, prompt_file: prompt });
  const finding = { local_id: "L1", severity: "MAJOR", description: "the P-2.15 test does not pin syncApplyMs", ...CLAIM, ...fields };
  fs.writeFileSync(task.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: "working tree", findings: [finding] })}\nVERDICT: FIX-FIRST (1 must-fix)\n`);
  await tools.record_result.run({ run_id, lane });
}

test("P-6.1 a MAJOR adopted on a test run is ADOPTED", async () => {
  const { run_id } = await flaggedRun(plain);
  const finding = await addFinding(run_id, { description: "the price is wrong for a fan" });
  const evidenceId = await receipt(run_id, finding.id, NODE_TEST);
  adopt(run_id, finding.id, evidenceId);
  assertAdopted(run_id, finding.id, evidenceId);
});

test("P-6.2 a gate defect added with gate_defect: true is ADOPTED on a grep-count receipt", async () => {
  const { run_id } = await flaggedRun(plain);
  const finding = await addFinding(run_id, { gate_defect: true, description: "the AC-2 check passes having run no test" });
  assert.equal(findingOf(run_id, finding.id).gate_defect, true);
  const evidenceId = await receipt(run_id, finding.id, GREP_COUNT);
  adopt(run_id, finding.id, evidenceId);
  assertAdopted(run_id, finding.id, evidenceId);

  const behaviour = await addFinding(run_id, { description: "the price is wrong for a fan" });
  const behaviourReceipt = await receipt(run_id, behaviour.id, GREP_COUNT);
  assert.throws(() => adopt(run_id, behaviour.id, behaviourReceipt), STATIC_REFUSAL);
});

test("P-6.3 a MAJOR bound to a pin of the gated plan with runtime_obligation is ADOPTED with no receipt", async () => {
  const plan = path.join(root, "obligation.plan.md");
  write(plan, planText({ steps: 1, extra: "\n## Pins\n\n- P-1.1 GET / serves the body\n" }));
  const snapshot = crypto.createHash("sha256").update(fs.readFileSync(plan)).digest("hex");
  const { run_id } = await flaggedRun(() => ({ artifact_path: plan, snapshot }));
  const finding = await addFinding(run_id, { description: "the plan never checks the body" });
  tools.adjudicate.run({ run_id, finding_id: finding.id, disposition: "ADOPTED", runtime_obligation: "P-1.1" });
  const f = findingOf(run_id, finding.id);
  assert.equal(f.disposition, "ADOPTED");
  assert.equal(f.runtime_obligation, "P-1.1");
  assert.equal(f.runtime_disposition, null);
});

test("P-6.4 ADJUDICATED-INVALID with user_decision and accept_fix on a landed ADOPTED fix are accepted", async () => {
  const { run_id } = await flaggedRun(plain);
  const ruledOut = await addFinding(run_id, { description: "the summary view hides the price" });
  tools.adjudicate.run({ run_id, finding_id: ruledOut.id, disposition: "ADJUDICATED-INVALID", user_decision: "AC-2 covers the detail view only" });
  assert.equal(findingOf(run_id, ruledOut.id).disposition, "ADJUDICATED-INVALID");

  const fixed = await addFinding(run_id, { description: "the price is wrong for a fan" });
  const evidenceId = await receipt(run_id, fixed.id, CURL);
  adopt(run_id, fixed.id, evidenceId, { cycle_fixed: 1 });
  const accepted = tools.accept_fix.run({ run_id, finding_id: fixed.id, operator_decision: "the fix landed; accept it" });
  assert.equal(accepted.disposition, "ADOPTED");
  assert.equal(accepted.resolved, true);
});

test("P-6.5 after the review target moves, a forced re-adoption and a carried-finding call keep the original receipt", async () => {
  const { run_id } = await flaggedRun(plain);
  const finding = await addFinding(run_id, { description: "the price is wrong for a fan" });
  const evidenceId = await receipt(run_id, finding.id, CURL);
  adopt(run_id, finding.id, evidenceId);
  assertAdopted(run_id, finding.id, evidenceId);

  await tools.gate_status.run({ run_id, snapshot: "b".repeat(40) });
  tools.adjudicate.run({ run_id, finding_id: finding.id, disposition: "ADOPTED", force: true, note: "re-adopted on the moved target", evidence: evidenceId });
  assertAdopted(run_id, finding.id, evidenceId);

  await tools.gate_status.run({ run_id, snapshot: "c".repeat(40) });
  tools.adjudicate.run({ run_id, finding_id: finding.id, disposition: "ADOPTED", cycle_fixed: 1, force: true, note: "carried: the fix landed in wave 1" });
  const f = findingOf(run_id, finding.id);
  assert.equal(f.runtime_disposition, evidenceId);
  assert.equal(f.cycle_fixed, 1);
});

test("P-6.6 a coverage MAJOR is ADOPTED on a static receipt by both routes; another lane's label never exempts a behaviour report", async () => {
  {
    const { run_id } = await flaggedRun(plain);
    const finding = await addFinding(run_id, { coverage: true });
    assert.equal(findingOf(run_id, finding.id).coverage, true);
    const evidenceId = await receipt(run_id, finding.id, STATIC);
    adopt(run_id, finding.id, evidenceId);
    assertAdopted(run_id, finding.id, evidenceId);
  }
  {
    const { run_id } = await flaggedRun(plain);
    await laneReturns(run_id, "codex", { coverage: true });
    const finding = await addFinding(run_id);
    await tools.reconcile_review.run({ run_id, lane: "codex", resolutions: [{ local_id: "L1", disposition: "new", finding_id: finding.id, evidence: "new defect" }] });
    assert.equal(findingOf(run_id, finding.id).coverage, true);
    const evidenceId = await receipt(run_id, finding.id, STATIC);
    adopt(run_id, finding.id, evidenceId);
    assertAdopted(run_id, finding.id, evidenceId);
  }
  {
    const { run_id } = await flaggedRun(plain);
    await laneReturns(run_id, "codex", { gate_defect: true, realism: "EXPECTED", description: "the AC-2 check passes having run no test" });
    const finding = await addFinding(run_id, { description: "the AC-2 check passes having run no test" });
    await tools.reconcile_review.run({ run_id, lane: "codex", resolutions: [{ local_id: "L1", disposition: "new", finding_id: finding.id, evidence: "new defect" }] });
    assert.equal(findingOf(run_id, finding.id).gate_defect, true);
    const evidenceId = await receipt(run_id, finding.id, GREP_COUNT);
    adopt(run_id, finding.id, evidenceId);
    assertAdopted(run_id, finding.id, evidenceId);
  }
  for (const label of [{ coverage: true }, { gate_defect: true, realism: "EXPECTED" }]) {
    const { run_id } = await flaggedRun(plain);
    await laneReturns(run_id, "codex", { description: "the price is wrong for a fan" });
    const root = await addFinding(run_id, { description: "the price is wrong for a fan" });
    await tools.reconcile_review.run({ run_id, lane: "codex", resolutions: [{ local_id: "L1", disposition: "new", finding_id: root.id, evidence: "new defect" }] });
    const alone = await receipt(run_id, root.id, GREP_COUNT);
    assert.throws(() => adopt(run_id, root.id, alone), STATIC_REFUSAL);

    await laneReturns(run_id, "claude-blind", label);
    const dupReceipt = await receipt(run_id, root.id, GREP_COUNT);
    await addFinding(run_id, { lane: "claude-blind", duplicate_of: root.id, evidence: dupReceipt });
    await tools.reconcile_review.run({ run_id, lane: "claude-blind", resolutions: [{ local_id: "L1", disposition: "duplicate", finding_id: root.id, evidence: "same pin" }] });
    const state = findingOf(run_id, root.id);
    assert.notEqual(state.coverage, true);
    assert.notEqual(state.gate_defect, true);
    assert.equal(state.independent_reports.find((r) => r.lane === "claude-blind").coverage, undefined);
    const kept = tools.get_run.run({ run_id }).lanes["claude-blind"].results.at(-1).review_reconciliation.findings[0];
    assert.equal(kept.coverage === true || kept.gate_defect === true, true, "the label is kept on the duplicate's own report");
    const evidenceId = await receipt(run_id, root.id, GREP_COUNT);
    assert.throws(() => adopt(run_id, root.id, evidenceId), STATIC_REFUSAL);
    assert.equal(findingOf(run_id, root.id).disposition, null);
  }
  for (const ledgered of [true, false]) {
    const { run_id } = await flaggedRun(plain);
    await laneReturns(run_id, "codex", { coverage: true });
    const root = await addFinding(run_id);
    await tools.reconcile_review.run({ run_id, lane: "codex", resolutions: [{ local_id: "L1", disposition: "new", finding_id: root.id, evidence: "new defect" }] });
    await laneReturns(run_id, "claude-blind", { description: "the price is wrong for a fan" });
    if (ledgered) {
      const dupReceipt = await receipt(run_id, root.id, GREP_COUNT);
      await addFinding(run_id, { lane: "claude-blind", duplicate_of: root.id, description: "the price is wrong for a fan", evidence: dupReceipt });
    }
    await tools.reconcile_review.run({ run_id, lane: "claude-blind", resolutions: [{ local_id: "L1", disposition: "duplicate", finding_id: root.id, evidence: "same pin" }] });
    const evidenceId = await receipt(run_id, root.id, STATIC);
    assert.throws(() => adopt(run_id, root.id, evidenceId), STATIC_REFUSAL);
    assert.equal(findingOf(run_id, root.id).disposition, null);
  }
  {
    const { run_id } = await flaggedRun(plain);
    await laneReturns(run_id, "codex", { coverage: true });
    const root = await addFinding(run_id);
    await tools.reconcile_review.run({ run_id, lane: "codex", resolutions: [{ local_id: "L1", disposition: "new", finding_id: root.id, evidence: "new defect" }] });
    await laneReturns(run_id, "claude-blind", { coverage: true });
    const dupReceipt = await receipt(run_id, root.id, GREP_COUNT);
    await addFinding(run_id, { lane: "claude-blind", duplicate_of: root.id, evidence: dupReceipt });
    await tools.reconcile_review.run({ run_id, lane: "claude-blind", resolutions: [{ local_id: "L1", disposition: "duplicate", finding_id: root.id, evidence: "same pin" }] });
    const evidenceId = await receipt(run_id, root.id, STATIC);
    adopt(run_id, root.id, evidenceId);
    assertAdopted(run_id, root.id, evidenceId);
  }
});

test("a separately ledgered report merged by link_duplicate is exempt only by its own lane's label, in either order", async () => {
  const cases = [
    { rootLabel: { gate_defect: true, realism: "EXPECTED" }, memberLabel: { gate_defect: true, realism: "EXPECTED" }, reconcileFirst: false, adopted: true },
    { rootLabel: { gate_defect: true, realism: "EXPECTED" }, memberLabel: { gate_defect: true, realism: "EXPECTED" }, reconcileFirst: true, adopted: true },
    { rootLabel: { coverage: true }, memberLabel: { coverage: true }, reconcileFirst: false, adopted: true },
    { rootLabel: { gate_defect: true, realism: "EXPECTED" }, memberLabel: { description: "the price is wrong for a fan" }, reconcileFirst: false, adopted: false },
    { rootLabel: { coverage: true }, memberLabel: { description: "the price is wrong for a fan" }, reconcileFirst: true, adopted: false },
    { rootLabel: { description: "the price is wrong for a fan" }, memberLabel: { coverage: true }, reconcileFirst: false, adopted: false },
  ];
  for (const { rootLabel, memberLabel, reconcileFirst, adopted } of cases) {
    const { run_id } = await flaggedRun(plain);
    await laneReturns(run_id, "codex", rootLabel);
    const root = await addFinding(run_id);
    await tools.reconcile_review.run({ run_id, lane: "codex", resolutions: [{ local_id: "L1", disposition: "new", finding_id: root.id, evidence: "new defect" }] });

    await laneReturns(run_id, "claude-blind", memberLabel);
    const member = await addFinding(run_id, { lane: "claude-blind" });
    const reconcileMember = () =>
      tools.reconcile_review.run({ run_id, lane: "claude-blind", resolutions: [{ local_id: "L1", disposition: "duplicate", finding_id: member.id, evidence: "same pin" }] });
    if (reconcileFirst) await reconcileMember();
    const mergeReceipt = await receipt(run_id, member.id, GREP_COUNT);
    await tools.link_duplicate.run({ run_id, finding_id: member.id, duplicate_of: root.id, evidence: mergeReceipt });
    if (!reconcileFirst) await reconcileMember();
    assert.notEqual(findingOf(run_id, member.id).gate_defect, true);
    assert.notEqual(findingOf(run_id, member.id).coverage, true);

    const evidenceId = await receipt(run_id, root.id, GREP_COUNT);
    if (adopted) {
      adopt(run_id, root.id, evidenceId);
      assertAdopted(run_id, root.id, evidenceId);
    } else {
      assert.throws(() => adopt(run_id, root.id, evidenceId), STATIC_REFUSAL);
      assert.equal(findingOf(run_id, root.id).disposition, null);
    }
  }
});

test("a lane's labelled sibling report never exempts that lane's unlabelled merged report", async () => {
  const { run_id } = await flaggedRun(plain);
  await laneReturns(run_id, "codex", { gate_defect: true, realism: "EXPECTED" });
  const root = await addFinding(run_id);
  await tools.reconcile_review.run({ run_id, lane: "codex", resolutions: [{ local_id: "L1", disposition: "new", finding_id: root.id, evidence: "new defect" }] });

  const prompt = path.join(path.dirname(stateDir), `prompt-${run_id}-siblings.md`);
  fs.writeFileSync(prompt, "review");
  const task = await tools.assign_task.run({ run_id, lane: "claude-blind", prompt_file: prompt });
  const behaviour = { local_id: "L1", severity: "MAJOR", description: "the price is wrong for a fan", ...CLAIM };
  const coverage = { local_id: "L2", severity: "MAJOR", description: "the P-2.15 test does not pin syncApplyMs", ...CLAIM, coverage: true };
  fs.writeFileSync(task.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: "working tree", findings: [behaviour, coverage] })}\nVERDICT: FIX-FIRST (2 must-fix)\n`);
  await tools.record_result.run({ run_id, lane: "claude-blind" });

  const member = await addFinding(run_id, { lane: "claude-blind", description: "the price is wrong for a fan" });
  await tools.reconcile_review.run({
    run_id,
    lane: "claude-blind",
    resolutions: [
      { local_id: "L1", disposition: "new", finding_id: member.id, evidence: "new defect" },
      { local_id: "L2", disposition: "duplicate", finding_id: root.id, evidence: "same pin" },
    ],
  });
  const mergeReceipt = await receipt(run_id, member.id, GREP_COUNT);
  await tools.link_duplicate.run({ run_id, finding_id: member.id, duplicate_of: root.id, evidence: mergeReceipt });

  const evidenceId = await receipt(run_id, root.id, GREP_COUNT);
  assert.throws(() => adopt(run_id, root.id, evidenceId), STATIC_REFUSAL);
  assert.equal(findingOf(run_id, root.id).disposition, null);
});

test("a coverage label aimed at one merged finding never exempts the same lane's separately ledgered behaviour finding", async () => {
  const { run_id } = await flaggedRun(plain);
  await laneReturns(run_id, "codex", { gate_defect: true, realism: "EXPECTED" });
  const root = await addFinding(run_id);
  await tools.reconcile_review.run({ run_id, lane: "codex", resolutions: [{ local_id: "L1", disposition: "new", finding_id: root.id, evidence: "new defect" }] });

  await laneReturns(run_id, "claude-blind", { coverage: true });
  const behaviour = await addFinding(run_id, { lane: "claude-blind", description: "the price is wrong for a fan" });
  const coverage = await addFinding(run_id, { lane: "claude-blind" });
  await tools.reconcile_review.run({ run_id, lane: "claude-blind", resolutions: [{ local_id: "L1", disposition: "duplicate", finding_id: coverage.id, evidence: "same pin" }] });
  for (const member of [behaviour, coverage]) {
    const mergeReceipt = await receipt(run_id, member.id, GREP_COUNT);
    await tools.link_duplicate.run({ run_id, finding_id: member.id, duplicate_of: root.id, evidence: mergeReceipt });
  }

  const evidenceId = await receipt(run_id, root.id, GREP_COUNT);
  assert.throws(() => adopt(run_id, root.id, evidenceId), STATIC_REFUSAL);
  assert.equal(findingOf(run_id, root.id).disposition, null);
});

test("a lane's coverage label aimed at a merged finding never exempts that lane's unlabelled re-report of the root", async () => {
  const { run_id } = await flaggedRun(plain);
  await laneReturns(run_id, "codex", { gate_defect: true, realism: "EXPECTED" });
  const root = await addFinding(run_id);
  await tools.reconcile_review.run({ run_id, lane: "codex", resolutions: [{ local_id: "L1", disposition: "new", finding_id: root.id, evidence: "new defect" }] });

  const dupReceipt = await receipt(run_id, root.id, GREP_COUNT);
  await addFinding(run_id, { lane: "claude-blind", duplicate_of: root.id, description: "the price is wrong for a fan", evidence: dupReceipt });
  const coverage = await tools.ledger_add.run({ run_id, severity: "MAJOR", description: "the P-2.15 test does not pin syncApplyMs", coverage: true, ...CLAIM });
  const mergeReceipt = await receipt(run_id, coverage.id, GREP_COUNT);
  await tools.link_duplicate.run({ run_id, finding_id: coverage.id, duplicate_of: root.id, evidence: mergeReceipt });
  await laneReturns(run_id, "claude-blind", { coverage: true });
  await tools.reconcile_review.run({ run_id, lane: "claude-blind", resolutions: [{ local_id: "L1", disposition: "duplicate", finding_id: coverage.id, evidence: "same pin" }] });

  const evidenceId = await receipt(run_id, root.id, GREP_COUNT);
  assert.throws(() => adopt(run_id, root.id, evidenceId), STATIC_REFUSAL);
  assert.equal(findingOf(run_id, root.id).disposition, null);
});

test("a coverage duplicate from the root's own lane never exempts the unlabelled behaviour root", async () => {
  const { run_id } = await flaggedRun(plain);
  const root = await addFinding(run_id, { description: "the price is wrong for a fan" });
  await laneReturns(run_id, "codex", { coverage: true });
  await tools.reconcile_review.run({ run_id, lane: "codex", resolutions: [{ local_id: "L1", disposition: "duplicate", finding_id: root.id, evidence: "same pin" }] });
  assert.notEqual(findingOf(run_id, root.id).coverage, true);

  const evidenceId = await receipt(run_id, root.id, STATIC);
  assert.throws(() => adopt(run_id, root.id, evidenceId), STATIC_REFUSAL);
  assert.equal(findingOf(run_id, root.id).disposition, null);
});

test("reconciling a new coverage report onto an already merged finding labels that finding only, never the behaviour root", async () => {
  const { run_id } = await flaggedRun(plain);
  await laneReturns(run_id, "codex", { description: "the price is wrong for a fan" });
  const root = await addFinding(run_id, { description: "the price is wrong for a fan" });
  await tools.reconcile_review.run({ run_id, lane: "codex", resolutions: [{ local_id: "L1", disposition: "new", finding_id: root.id, evidence: "new defect" }] });

  const member = await addFinding(run_id, { lane: "claude-blind" });
  const mergeReceipt = await receipt(run_id, member.id, GREP_COUNT);
  await tools.link_duplicate.run({ run_id, finding_id: member.id, duplicate_of: root.id, evidence: mergeReceipt });
  await laneReturns(run_id, "claude-blind", { coverage: true });
  await tools.reconcile_review.run({ run_id, lane: "claude-blind", resolutions: [{ local_id: "L1", disposition: "new", finding_id: member.id, evidence: "new defect" }] });
  assert.equal(findingOf(run_id, member.id).coverage, true);
  assert.notEqual(findingOf(run_id, root.id).coverage, true);

  const evidenceId = await receipt(run_id, root.id, STATIC);
  assert.throws(() => adopt(run_id, root.id, evidenceId), STATIC_REFUSAL);
  assert.equal(findingOf(run_id, root.id).disposition, null);
});

test("the root's own lane reconciling a new coverage report onto its merged finding labels that finding only, never the root", async () => {
  const { run_id } = await flaggedRun(plain);
  const root = await addFinding(run_id, { description: "the price is wrong for a fan" });
  const member = await addFinding(run_id);
  const mergeReceipt = await receipt(run_id, member.id, GREP_COUNT);
  await tools.link_duplicate.run({ run_id, finding_id: member.id, duplicate_of: root.id, evidence: mergeReceipt });
  await laneReturns(run_id, "codex", { coverage: true });
  await tools.reconcile_review.run({ run_id, lane: "codex", resolutions: [{ local_id: "L1", disposition: "new", finding_id: member.id, evidence: "new defect" }] });
  assert.equal(findingOf(run_id, member.id).coverage, true);
  assert.notEqual(findingOf(run_id, root.id).coverage, true);

  const evidenceId = await receipt(run_id, root.id, STATIC);
  assert.throws(() => adopt(run_id, root.id, evidenceId), STATIC_REFUSAL);
  assert.equal(findingOf(run_id, root.id).disposition, null);
});
