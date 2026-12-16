// Re-attesting a carried finding after a merge: when the finding's baseline was taken on the already-fixed head (a
// rebaseline there), a fresh replay on that head can never differ from it, and the 4K session tried five times. The
// refusal now says so and names the build's merge-recorded finding-check receipt to cite instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers, read, write } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-reattest-");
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

test("a replay against a baseline taken on the same head is refused with the reason and the merge-recorded receipt to cite", async () => {
  const repo = makeRepo(root, "reattest", { stateDir });
  const run = await createNewRulesBuild(tools, root, { name: "reattest", repo, plan_opts: { steps: 1 } });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await D.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await D.attest(run, lane.lane_id, "T-1");
  await D.merge(run);
  const gateId = (await D.call("open_wave_gate", { run_id: run.run_id })).gate_run_id;
  const f = await D.call("ledger_add", { run_id: gateId, severity: "MAJOR", description: "fixture", scope_kind: "requirement", scope_ref: "AC-1", trigger: "GET /", consequence: "wrong", evidence: "fixture" });
  dock.setControl({ exec: [...execRules([...CLAIMS, "P-1.1", f.id])] });

  // baseline and replay both on the merged (already fixed) head
  const dep = await tools.start_deployment.run({ run_id: gateId });
  const take = () => tools.run_claim_check.run({ run_id: gateId, deployment_id: dep.deployment_id, claim: f.id, service: "web", argv: ["echo", `${f.id}: ok`], expected: `${f.id}: ok`, observation: "state" });
  const baseline = await take();
  await D.call("adjudicate", { run_id: gateId, finding_id: f.id, disposition: "ADOPTED", evidence: baseline.evidence_id });
  await D.call("adjudicate", { run_id: gateId, finding_id: f.id, disposition: "ADOPTED", force: true, note: "fixed in wave 1", cycle_fixed: 1, evidence: baseline.evidence_id });
  await tools.stop_deployment.run({ run_id: gateId, deployment_id: dep.deployment_id });

  // the build's merge recorded a verified finding check for it on this head
  const built = await tools.start_deployment.run({ run_id: run.run_id });
  const check = await tools.run_claim_check.run({ run_id: run.run_id, deployment_id: built.deployment_id, claim: f.id, service: "web", argv: ["echo", `${f.id}: ok`], expected: `${f.id}: ok`, observation: "fixed" });
  await tools.stop_deployment.run({ run_id: run.run_id, deployment_id: built.deployment_id });
  const state = read(run.state_file);
  state.waves.at(-1).merge.runtime_evidence = { ...(state.waves.at(-1).merge.runtime_evidence ?? {}), [f.id]: check.evidence_id };
  write(run.state_file, state);

  const dep2 = await tools.start_deployment.run({ run_id: gateId });
  const replay = await tools.run_claim_check.run({ run_id: gateId, deployment_id: dep2.deployment_id, claim: f.id, service: "web", argv: ["echo", `${f.id}: ok`], expected: `${f.id}: ok`, observation: "state", verdict: "contradicted" });
  await tools.stop_deployment.run({ run_id: gateId, deployment_id: dep2.deployment_id });
  assert.equal(replay.outcome, "contradicted");

  const laneName = Object.keys((await D.call("get_run", { run_id: gateId })).lanes)[0];
  const attest = (evidence) => D.call("attest", { run_id: gateId, lane: laneName, attestations: [{ finding_id: f.id, stance: "FIXED", evidence }] });
  let message = "";
  try { await attest(replay.evidence_id); } catch (err) { message = err.message; }
  assert.match(message, new RegExp(`${baseline.evidence_id} was itself taken on this source, so no replay here can differ from it`));
  assert.match(message, new RegExp(`or cite ${check.evidence_id}: the build's verified finding-check receipt for ${f.id} that a wave merge recorded on this merged head`));
  assert.match(message, /taken on the defective revision, not on the fixed head/);
  // citing the named receipt is accepted
  await attest(check.evidence_id);
  assert.ok((await D.call("get_run", { run_id: gateId })).findings.find((x) => x.id === f.id).attestations.some((a) => a.stance === "FIXED"));
});
