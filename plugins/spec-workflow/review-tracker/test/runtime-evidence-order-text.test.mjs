// The runtime evidence guard ("F-n needs verified OrbStack evidence on the current review target ...") was hit 13 times in
// 10 minutes by one session: the descriptions and skills did not say the receipt comes first, and the refusal did not say
// why a cited id failed. The guard is unchanged; the order is stated in the tool descriptions and skills, and the refusal
// names the reason.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILLS = path.join(HERE, "..", "..", "skills");
const root = tmpRoot("rt-evidence-order-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, { REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_STATE_DIR: stateDir, REVIEW_TRACKER_COMPANION_ROOT: path.join(HERE, "..", "companions") });
const { tools } = await import("../server/review-tracker.mjs");
const CLAIMS = claimsOf({ steps: 1 });
const dock = installFakeDocker(root, { exec: execRules([...CLAIMS, "P-1.1"]) });
const D = drivers(tools);

test("ledger_add, adjudicate and reconcile_review state the receipt-first order and the claim to check", () => {
  assert.match(tools.ledger_add.description, /first run_claim_check with claim=<the duplicate_of id>, verdict verified/);
  assert.match(tools.adjudicate.description, /first run_claim_check with claim=<finding_id> .*verified for ADOPTED, contradicted for ADJUDICATED-INVALID or STALE/);
  assert.match(tools.reconcile_review.description, /run_claim_check with claim=<lane>\/<local_id> .*contradicted for rejected and verified for deferred/);
});

test("spec-ralph, spec-ralplan and spec-pr-review say receipt first on the steps that call them", () => {
  for (const skill of ["spec-ralph", "spec-ralplan", "spec-pr-review"]) {
    const text = fs.readFileSync(path.join(SKILLS, skill, "SKILL.md"), "utf8");
    assert.match(text, /\*\*Receipt first on a runtime run\.\*\*.*`run_claim_check` on the current review target, then cite the full `E-` id/, skill);
    assert.match(text, /`<lane>\/<local_id>`/, skill);
  }
});

test("the refusal names why: no E- id, an abbreviated id, or a receipt taken for another claim or outcome", async () => {
  const repo = makeRepo(root, "order", { stateDir });
  const run = await createNewRulesBuild(tools, root, { name: "order", repo, plan_opts: { steps: 1 } });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await D.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await D.attest(run, lane.lane_id, "T-1");
  await D.merge(run);
  const gateId = (await D.call("open_wave_gate", { run_id: run.run_id })).gate_run_id;
  const mk = (d) => D.call("ledger_add", { run_id: gateId, severity: "MAJOR", description: d, scope_kind: "requirement", scope_ref: "AC-1", trigger: "GET /", consequence: "wrong", evidence: "fixture" });
  const a = await mk("a");
  const b = await mk("b");
  dock.setControl({ exec: execRules([...CLAIMS, "P-1.1", a.id, b.id]) });
  const dep = await tools.start_deployment.run({ run_id: gateId });
  const onB = await tools.run_claim_check.run({ run_id: gateId, deployment_id: dep.deployment_id, claim: b.id, service: "web", argv: ["echo", `${b.id}: ok`], expected: `${b.id}: ok`, observation: "b" });
  await tools.stop_deployment.run({ run_id: gateId, deployment_id: dep.deployment_id });
  assert.equal(onB.outcome, "verified");

  const adopt = (evidence) => () => D.call("adjudicate", { run_id: gateId, finding_id: a.id, disposition: "ADOPTED", evidence });
  let refused = null;
  try { await adopt("read the code: it is wrong")(); } catch (e) { refused = e; }
  assert.ok(refused?.nextAction, "the refusal carries the run_claim_check action");
  assert.match(refused.nextAction.needs, /^deployment_id of the current deployment/, "the hint names deployment_id, which run_claim_check requires");
  await assert.rejects(async () => adopt("read the code: it is wrong")(), new RegExp(`${a.id} needs verified OrbStack evidence on the current review target .*\\(the evidence cites no E- id`));
  await assert.rejects(async () => adopt(`see ${onB.evidence_id.slice(0, 10)}`)(), /cites an abbreviated E- id; cite the full 32-hex id/);
  await assert.rejects(async () => adopt(onB.evidence_id)(), new RegExp(`${onB.evidence_id} was taken for claim ${b.id}; run run_claim_check with claim ${a.id}`));
  await assert.rejects(async () => D.call("adjudicate", { run_id: gateId, finding_id: b.id, disposition: "ADJUDICATED-INVALID", note: "x", evidence: onB.evidence_id }),
    new RegExp(`${onB.evidence_id} is verified; this call needs a contradicted receipt`));
  // the guard still accepts the right receipt
  await D.call("adjudicate", { run_id: gateId, finding_id: b.id, disposition: "ADOPTED", evidence: onB.evidence_id });
});
