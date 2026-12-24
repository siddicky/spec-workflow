import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { tmpRoot, makeRepo, installFakeDocker, write, read, git, planText, refused } from "./helpers/realign.mjs";

const root = tmpRoot("rt-pinned-verdict-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
const { tools } = await import("../server/review-tracker.mjs");
const docker = installFakeDocker(root);

const PLAN_NAME = "body.plan.md";
const PLAN = planText({ steps: 1, extra: "\n## Pins\n\n- P-1.1 GET / serves the body\n" });
const LINE_COUNT = PLAN.split("\n").length - 1;
const LANE = "codex";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

async function planReview(name, { committed = false } = {}) {
  const repo = makeRepo(root, name, { stateDir, files: { "src/server.js": "export const body = null;\n" } });
  const plan = path.join(repo, ".claude", "specs", PLAN_NAME);
  write(plan, PLAN);
  if (committed) {
    git(repo, "add", ".claude");
    git(repo, "commit", "-qm", "plan");
  }
  const run = await tools.create_run.run({
    name, base_dir: path.join(root, "reviews", name), artifact_path: plan, snapshot: sha256(PLAN),
    lanes: [LANE], runtime: {}, runtime_repo: repo, confirmation_scope: "full", convergence_check: false, review_contract_version: 0,
  });
  assert.equal(run.runtime_skipped, undefined);
  return { run_id: run.run_id, repo, plan };
}

const addFinding = (run_id, description) => tools.ledger_add.run({ run_id, severity: "MAJOR", description });

async function pinnedFindings(run_id, count) {
  const ids = [];
  for (let i = 1; i <= count; i++) {
    const { id } = await addFinding(run_id, `the plan omits behavior ${i}`);
    await tools.adjudicate.run({ run_id, finding_id: id, disposition: "ADOPTED", runtime_obligation: "P-1.1", cycle_fixed: 1 });
    ids.push(id);
  }
  return ids;
}

const trackerFile = (run_id) => tools.get_run.run({ run_id }).tracker_file;
const attestationsOf = (run_id, id) => read(trackerFile(run_id)).findings.find((f) => f.id === id).attestations;
const attest = async (run_id, finding_id, stance, evidence) =>
  tools.attest.run({ run_id, lane: LANE, attestations: [{ finding_id, stance, ...(evidence === undefined ? {} : { evidence }) }] });

async function recordAttestOutput(run_id, finding_ids, lines) {
  const prompt = path.join(root, `${run_id}-${finding_ids.join("-")}.prompt.md`);
  write(prompt, "attest the landed fixes\n");
  const task = await tools.assign_task.run({ run_id, lane: LANE, kind: "attest", finding_ids, prompt_file: prompt });
  write(task.output_file, `${lines.join("\n")}\n`);
  return tools.record_result.run({ run_id, lane: LANE, kind: "attest", exit_code: 0 });
}

const refusal = (id, stance) =>
  `${id}: ${stance} on a finding bound to plan pin P-1.1 needs a citation of the plan as it stands now: write plan:<line> (1 to ${LINE_COUNT}) in the evidence. No receipt is needed.`;

const citedVerdicts = ([first, second, third]) => [
  [first, "PARTIAL", "plan:3 still omits the body"],
  [second, "NOT-FIXED", `${PLAN_NAME}:3 names no body`],
  [third, "PARTIAL", `.claude/specs/${PLAN_NAME}:3 names half of it`],
];

function assertRecorded(run_id, id, stance, evidence) {
  assert.deepEqual(attestationsOf(run_id, id).map((a) => [a.stance, a.evidence]), [[stance, evidence]]);
}

async function assertHolds(run_id, id, stance) {
  const gate = await tools.gate_status.run({ run_id });
  assert.notEqual(gate.gate, "OPEN");
  assert.ok(gate.unresolved_must_fix.some((entry) => entry.startsWith(`${id}(`) && entry.includes(stance)), gate.unresolved_must_fix.join("; "));
}

test("P-5.1 attest and record_result record PARTIAL and NOT-FIXED on a pinned finding from a plan line, with no receipt", async () => {
  const { run_id, plan } = await planReview("p51");
  const ids = await pinnedFindings(run_id, 5);
  for (const [id, stance, evidence] of citedVerdicts(ids)) {
    const result = await attest(run_id, id, stance, evidence);
    assert.deepEqual(result.applied.map((a) => [a.finding_id, a.stance]), [[id, stance]]);
    assertRecorded(run_id, id, stance, evidence);
  }
  const [, , , fourth, fifth] = ids;
  const result = await recordAttestOutput(run_id, [fourth, fifth], [
    `ATTEST ${fourth}: PARTIAL — plan:3 still omits the body`,
    `ATTEST ${fifth}: NOT-FIXED — ${plan}:3 names no body`,
  ]);
  assert.deepEqual(result.applied, [`${fourth}:PARTIAL`, `${fifth}:NOT-FIXED`]);
  assert.deepEqual(result.rejected, []);
  assertRecorded(run_id, fourth, "PARTIAL", "plan:3 still omits the body");
  assertRecorded(run_id, fifth, "NOT-FIXED", `${plan}:3 names no body`);
});

test("P-5.2 PARTIAL and NOT-FIXED with no valid plan citation are refused through both tools and store nothing", async () => {
  const { run_id } = await planReview("p52");
  const uncited = ["the body is missing", "plan:0", `plan:${LINE_COUNT + 1}`, "myplan:3", "other.md:3", `other/${PLAN_NAME}:3`];
  const ids = await pinnedFindings(run_id, uncited.length);
  for (const [i, evidence] of uncited.entries()) {
    const id = ids[i];
    for (const stance of ["PARTIAL", "NOT-FIXED"]) {
      assert.equal(await refused(attest(run_id, id, stance, evidence)), refusal(id, stance), evidence);
      const result = await recordAttestOutput(run_id, [id], [`ATTEST ${id}: ${stance} — ${evidence}`]);
      assert.deepEqual(result.applied, [], evidence);
      assert.deepEqual(result.rejected, [refusal(id, stance)], evidence);
    }
    assert.deepEqual(attestationsOf(run_id, id), []);
  }
});

test("P-5.3 a recorded PARTIAL or NOT-FIXED holds the gate on its finding, and FIXED does not", async () => {
  const held = await planReview("p53-held");
  const ids = await pinnedFindings(held.run_id, 5);
  for (const [id, stance, evidence] of citedVerdicts(ids)) {
    await attest(held.run_id, id, stance, evidence);
    await assertHolds(held.run_id, id, stance);
  }
  for (const [id, stance, evidence] of [[ids[3], "PARTIAL", "plan:3 still omits the body"], [ids[4], "NOT-FIXED", `${held.plan}:3 names no body`]]) {
    await recordAttestOutput(held.run_id, [id], [`ATTEST ${id}: ${stance} — ${evidence}`]);
    await assertHolds(held.run_id, id, stance);
  }

  const fixed = await planReview("p53-fixed");
  for (const id of await pinnedFindings(fixed.run_id, 5)) await attest(fixed.run_id, id, "FIXED", "P-1.1 names the response");
  const gate = await tools.gate_status.run({ run_id: fixed.run_id });
  assert.deepEqual(gate.unresolved_must_fix, []);
});

async function receiptAdoptedFinding(run_id) {
  const { id } = await addFinding(run_id, "GET / serves no body");
  const line = `${id}: no body`;
  docker.setControl({ exec: [{ when: `echo ${line}`, stdout: `${line}\n` }] });
  const deployment = await tools.start_deployment.run({ run_id });
  const receipt = await tools.run_claim_check.run({
    run_id, deployment_id: deployment.deployment_id, claim: id, service: "web", argv: ["echo", line], expected: line, observation: "the body is absent",
  });
  await tools.stop_deployment.run({ run_id, deployment_id: deployment.deployment_id });
  assert.equal(receipt.outcome, "verified");
  await tools.adjudicate.run({ run_id, finding_id: id, disposition: "ADOPTED", evidence: receipt.evidence_id, cycle_fixed: 1 });
  return id;
}

test("P-5.4 a plan citation is no receipt on a finding with no pin: every fix verdict is refused", async () => {
  const { run_id } = await planReview("p54");
  const id = await receiptAdoptedFinding(run_id);
  for (const [stance, outcome] of [["PARTIAL", "verified"], ["NOT-FIXED", "verified"], ["FIXED", "contradicted"]])
    assert.match(await refused(attest(run_id, id, stance, "plan:3 still omits the body")), new RegExp(`${id} needs ${outcome} OrbStack evidence`));
  assert.deepEqual(attestationsOf(run_id, id), []);
});

test("P-5.5 the citation rule is the same with the plan committed and with it untracked", async () => {
  for (const committed of [true, false]) {
    const { run_id, repo } = await planReview(committed ? "p55-committed" : "p55-untracked", { committed });
    assert.equal(git(repo, "ls-files", "--", `.claude/specs/${PLAN_NAME}`) !== "", committed);
    const ids = await pinnedFindings(run_id, 3);
    assert.equal(await refused(attest(run_id, ids[0], "PARTIAL", "the body is missing")), refusal(ids[0], "PARTIAL"));
    assert.deepEqual(attestationsOf(run_id, ids[0]), []);
    for (const [id, stance, evidence] of citedVerdicts(ids)) {
      await attest(run_id, id, stance, evidence);
      assertRecorded(run_id, id, stance, evidence);
    }
  }
});

test("a verdict with no evidence at all gets the citation refusal under the current review contract", async () => {
  const { run_id } = await planReview("no-evidence");
  const [id] = await pinnedFindings(run_id, 1);
  const state = read(trackerFile(run_id));
  state.review_contract_version = 1;
  write(trackerFile(run_id), state);
  assert.equal(await refused(attest(run_id, id, "PARTIAL")), refusal(id, "PARTIAL"));
  const result = await recordAttestOutput(run_id, [id], [`ATTEST ${id}: NOT-FIXED`]);
  assert.deepEqual(result.rejected, [refusal(id, "NOT-FIXED")]);
  assert.deepEqual(attestationsOf(run_id, id), []);
});

test("a citation counts at both ends of the plan, in a range, in brackets, and beside an unknown receipt id", async () => {
  const { run_id } = await planReview("citation-forms");
  const accepted = ["plan:1", `plan:${LINE_COUNT} ends early`, `plan:3-${LINE_COUNT + 5} omits it`, "(plan:3)", "plan:0 is wrong, plan:3 is right", `E-${"0".repeat(32)} and plan:3`];
  const ids = await pinnedFindings(run_id, accepted.length);
  for (const [i, evidence] of accepted.entries()) {
    await attest(run_id, ids[i], "PARTIAL", evidence);
    assertRecorded(run_id, ids[i], "PARTIAL", evidence);
  }
});

test("a finding whose pin the gated plan no longer has goes back to the receipt rule", async () => {
  const { run_id, plan } = await planReview("pin-removed");
  const [id] = await pinnedFindings(run_id, 1);
  const withoutPin = PLAN.replace("- P-1.1 GET / serves the body\n", "- none\n");
  write(plan, withoutPin);
  await tools.next_cycle.run({ run_id, snapshot: sha256(withoutPin), artifact_path: plan });
  for (const stance of ["PARTIAL", "NOT-FIXED"])
    assert.match(await refused(attest(run_id, id, stance, "plan:3 still omits the body")), new RegExp(`${id} needs verified OrbStack evidence`));
  assert.deepEqual(attestationsOf(run_id, id), []);
});
