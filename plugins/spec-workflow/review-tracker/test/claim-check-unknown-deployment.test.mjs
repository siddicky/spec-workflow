// run_claim_check with a deployment id the run does not hold threw the raw ENOENT of its deployment.json (slack-relay build,
// 2026-12-17: a deployment started under the build, used with its gate run). It is now a refusal that says whose
// deployment it is and names start_deployment for this run as next_action.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-deploy-refusals-");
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
const CLAIMS = claimsOf({ steps: 2 });
installFakeDocker(root, { exec: execRules([...CLAIMS, "P-1.1"]) });
const D = drivers(tools);
const EXECUTOR = (n) => `mkdir -p src && echo 1 > src/f${n}.txt`;
const refusal = async (promise) => {
  try { await promise; } catch (err) { return err; }
  throw new Error("the call was not refused");
};
const check = (run_id, deployment_id) => tools.run_claim_check.run({ run_id, deployment_id, claim: "P-1.1", service: "web", argv: ["echo", "P-1.1: ok"], expected: "P-1.1: ok", observation: "it holds" });

// a two-step build: T-1 iterated, attested and merged in wave 1, and wave 1's gate reviewed
async function buildWithGate(name) {
  const repo = makeRepo(root, name, { stateDir });
  const run = await createNewRulesBuild(tools, root, { name, repo, plan_opts: { steps: 2 } });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await D.iterate(run, "T-1", EXECUTOR(1));
  await D.attest(run, lane.lane_id, "T-1");
  await D.merge(run);
  await D.gateReview(run);
  const gateRunId = JSON.parse(fs.readFileSync(run.state_file, "utf8")).gate_run_id;
  assert.ok(gateRunId, "the build has a gate run");
  return { repo, run, gateRunId };
}

test("run_claim_check with a deployment of another run names that run and start_deployment for this one", async () => {
  const { run, gateRunId } = await buildWithGate("claim-other-run");
  const started = await tools.start_deployment.run({ run_id: run.run_id });
  try {
    const err = await refusal(check(gateRunId, started.deployment_id));
    assert.doesNotMatch(err.message, /ENOENT/);
    assert.match(err.message, new RegExp(`deployment ${started.deployment_id} is not a deployment of run ${gateRunId}`));
    assert.match(err.message, new RegExp(`it belongs to run ${run.run_id}`));
    assert.deepEqual(err.nextAction?.[0], { tool: "start_deployment", args: { run_id: gateRunId } });
  } finally { await tools.stop_deployment.run({ run_id: run.run_id, deployment_id: started.deployment_id }); }
});

test("run_claim_check with a deployment id no run holds names start_deployment for this run", async () => {
  const { run } = await buildWithGate("claim-unknown");
  const err = await refusal(check(run.run_id, "0123456789abcdef0123456789abcdef"));
  assert.doesNotMatch(err.message, /ENOENT/);
  assert.match(err.message, /no deployment 0123456789abcdef0123456789abcdef in run/);
  assert.deepEqual(err.nextAction?.[0], { tool: "start_deployment", args: { run_id: run.run_id } });
});
