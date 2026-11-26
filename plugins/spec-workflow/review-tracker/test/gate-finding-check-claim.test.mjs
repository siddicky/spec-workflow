// gateFindingCheck refuses a build receipt that a wave merge recorded for a finding when the receipt itself was taken for
// another claim ("<id> checks <claim>, not <finding>"). The live OrbStack test cannot reach this branch without writing the
// build's state (a merge records its receipt under its own claim), so it is pinned here: the build's receipt store and its
// merge record are set up in a temp state dir.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, writePlan, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers, read, write } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-gate-claim-");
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

test("a gate run refuses a merge-recorded receipt that was taken for another claim: '<id> checks <claim>, not <finding>'", async () => {
  const repo = makeRepo(root, "claim", { stateDir });
  const run = await createNewRulesBuild(tools, root, { name: "claim", repo, plan_opts: { steps: 1 } });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await D.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await D.attest(run, lane.lane_id, "T-1");
  await D.merge(run);
  const gate = await D.call("open_wave_gate", { run_id: run.run_id });
  const gateId = gate.gate_run_id;
  assert.ok(gateId, "the wave gate has a review run");

  // a verified receipt of the build, taken for P-1.1
  const built = await tools.start_deployment.run({ run_id: run.run_id });
  const taken = await tools.run_claim_check.run({ run_id: run.run_id, deployment_id: built.deployment_id, claim: "P-1.1", service: "web",
    argv: ["echo", "P-1.1: ok"], expected: "P-1.1: ok", observation: "it holds" });
  await tools.stop_deployment.run({ run_id: run.run_id, deployment_id: built.deployment_id });
  assert.equal(taken.outcome, "verified");

  // a finding on the gate run, adopted on a verified receipt of the gate run
  const finding = await D.call("ledger_add", { run_id: gateId, severity: "MAJOR", description: "fixture finding", scope_kind: "requirement", scope_ref: "AC-1",
    trigger: "GET /", consequence: "wrong body", evidence: "fixture" });
  dock.setControl({ exec: execRules([...CLAIMS, "P-1.1", finding.id]) });
  const dep = await tools.start_deployment.run({ run_id: gateId });
  const baseline = await tools.run_claim_check.run({ run_id: gateId, deployment_id: dep.deployment_id, claim: finding.id, service: "web",
    argv: ["echo", `${finding.id}: ok`], expected: `${finding.id}: ok`, observation: "baseline" });
  await tools.stop_deployment.run({ run_id: gateId, deployment_id: dep.deployment_id });
  await D.call("adjudicate", { run_id: gateId, finding_id: finding.id, disposition: "ADOPTED", evidence: baseline.evidence_id });

  // the build's merge record names the P-1.1 receipt as the finding's check
  const state = read(run.state_file);
  const merge = state.waves.at(-1).merge;
  merge.runtime_evidence = { ...(merge.runtime_evidence ?? {}), [finding.id]: taken.evidence_id };
  write(run.state_file, state);

  const laneName = Object.keys((await D.call("get_run", { run_id: gateId })).lanes)[0];
  assert.throws(
    () => D.call("attest", { run_id: gateId, lane: laneName, attestations: [{ finding_id: finding.id, stance: "FIXED", evidence: taken.evidence_id }] }),
    new RegExp(`${taken.evidence_id} checks P-1\\.1, not ${finding.id}`),
  );
});
