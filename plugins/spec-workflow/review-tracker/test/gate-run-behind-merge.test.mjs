// start_deployment on a wave gate's review run whose cycle snapshot is not the build's latest merge said only "review
// snapshot differs from the current merged wave" (slack-relay build, 2026-12-17). It now says which case holds and names
// the call that fixes it: open_wave_gate when the newest wave merged after the gate opened, the build run's own
// start_deployment while the newest wave has not merged yet.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-gate-behind-");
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

test("start_deployment on a gate run behind the build names the call that fixes it, for an unmerged and for a merged newest wave", async () => {
  const { run, gateRunId } = await buildWithGate("gate-behind");
  // wave 2 routed, its lane not merged: the gate run's snapshot is wave 1's merge, the newest wave has none
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
  const unmerged = await refusal(tools.start_deployment.run({ run_id: gateRunId }));
  assert.match(unmerged.message, /^review snapshot differs from the current merged wave/);
  assert.match(unmerged.message, /wave 2 has not merged yet/);
  assert.equal(unmerged.nextAction?.[0]?.tool, "start_deployment");
  assert.equal(unmerged.nextAction[0].args.run_id, run.run_id);

  const { lane } = await D.iterate(run, "T-2", EXECUTOR(2));
  await D.attest(run, lane.lane_id, "T-2");
  await D.merge(run);
  // wave 2 merged, its gate not opened: the gate run still reviews wave 1's head
  const behind = await refusal(tools.start_deployment.run({ run_id: gateRunId }));
  assert.match(behind.message, /^review snapshot differs from the current merged wave/);
  assert.match(behind.message, /open_wave_gate/);
  assert.deepEqual(behind.nextAction?.[0], { tool: "open_wave_gate", args: { run_id: run.run_id } });

  await D.call("open_wave_gate", { run_id: run.run_id });
  const started = await tools.start_deployment.run({ run_id: gateRunId });
  await tools.stop_deployment.run({ run_id: gateRunId, deployment_id: started.deployment_id });
});
