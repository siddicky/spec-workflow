// A wave-gate review run (a review state with gate_for) starts its deployments under its parent build's rules, never its own:
// a new-rules build's gate run takes the build's strict approved-recipe rule, its recipe location and its pinned environment
// hash, so it is refused exactly when the build is, with the same messages. The receipts of a deployment the build refuses
// would otherwise count as gate evidence. An old-rules build's gate run behaves as a review always did.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  tmpRoot, makeRepo, makeWorkspace, checkFor, writePlan, claimsOf, execRules, createNewRulesBuild, refused, installFakeDocker, receiptsOf, drivers, runtimeFor,
} from "./helpers/realign.mjs";
import { loadRecipe, recordApproval, RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-approved-gate-run-");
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
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
const CLAIMS = claimsOf({ steps: 1 });
const dock = installFakeDocker(root, { exec: execRules([...CLAIMS, "P-1.1"]) });
const D = drivers(tools);

const recipeFile = (repo) => path.join(repo, RECIPE_DIR, RECIPE_FILE);
const NEW_BUILD = /start a new build under the new recipe/;
const check = (run_id, deployment_id) => tools.run_claim_check.run({ run_id, deployment_id, claim: "P-1.1", service: "web", argv: ["echo", "P-1.1: ok"], expected: "P-1.1: ok", observation: "it holds" });

// a build with its one lane recorded, attested and merged, and its wave gate opened: the gate run is a review state of the build
async function buildWithGateRun(name, { legacy = false } = {}) {
  dock.setControl({ exec: execRules([...CLAIMS, "P-1.1"]) });
  const repo = makeRepo(root, name, { stateDir });
  const run = legacy
    ? await tools.create_impl_run.run({ repo, plan_path: writePlan(root, name, { steps: 1 }), path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor(CLAIMS) })
    : await createNewRulesBuild(tools, root, { name, repo, plan_opts: { steps: 1 } });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await D.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await D.attest(run, lane.lane_id, "T-1");
  await D.merge(run);
  const gate = await D.call("open_wave_gate", { run_id: run.run_id });
  assert.ok(gate.gate_run_id, "the wave gate has a review run");
  return { repo, run, gateRunId: gate.gate_run_id };
}

test("F-006 a new-rules build's gate run starts from the approved recipe with the build's environment hash, and its receipts carry it", async () => {
  const { repo, gateRunId } = await buildWithGateRun("gate-ok");
  const started = await tools.start_deployment.run({ run_id: gateRunId });
  try {
    assert.equal(started.environment_sha256, loadRecipe(repo).sha256);
    const receipt = await check(gateRunId, started.deployment_id);
    assert.equal(receipt.outcome, "verified");
    assert.equal(receipt.environment_sha256, loadRecipe(repo).sha256);
    assert.ok(receiptsOf(stateDir, gateRunId).every((r) => r.environment_sha256 === loadRecipe(repo).sha256));
  } finally {
    await tools.stop_deployment.run({ run_id: gateRunId, deployment_id: started.deployment_id });
  }
});

test("F-006 after a mid-build recipe edit, the gate run is refused as the build is and no Docker command runs", async () => {
  const { repo, run, gateRunId } = await buildWithGateRun("gate-edited");
  const original = fs.readFileSync(recipeFile(repo), "utf8");
  fs.writeFileSync(recipeFile(repo), original + " ");
  const before = dock.calls().length;
  const viaBuild = await refused(tools.start_deployment.run({ run_id: run.run_id }));
  const viaGate = await refused(tools.start_deployment.run({ run_id: gateRunId }));
  assert.match(viaGate, /changed since it was approved/);
  assert.equal(viaGate, viaBuild, "the gate run's message is the build's");
  assert.equal(dock.calls().length, before, "no Docker command ran");
  fs.writeFileSync(recipeFile(repo), original);
});

test("F-006 after a mid-build recipe edit that is approved again, the gate run is refused with the re-approval message and no Docker command runs", async () => {
  const { repo, run, gateRunId } = await buildWithGateRun("gate-reapproved");
  const original = fs.readFileSync(recipeFile(repo), "utf8");
  fs.writeFileSync(recipeFile(repo), original + " ");
  recordApproval(stateDir, repo);
  const before = dock.calls().length;
  const viaBuild = await refused(tools.start_deployment.run({ run_id: run.run_id }));
  const viaGate = await refused(tools.start_deployment.run({ run_id: gateRunId }));
  assert.match(viaGate, NEW_BUILD);
  assert.equal(viaGate, viaBuild, "the gate run's message is the build's");
  assert.equal(dock.calls().length, before, "no Docker command ran");
  // approving the original content again is what the build was created under
  fs.writeFileSync(recipeFile(repo), original);
  recordApproval(stateDir, repo);
  const started = await tools.start_deployment.run({ run_id: gateRunId });
  assert.equal(started.environment_sha256, loadRecipe(repo).sha256);
  await tools.stop_deployment.run({ run_id: gateRunId, deployment_id: started.deployment_id });
});

test("F-006 an old-rules build's gate run is unchanged: an edited recipe does not refuse it", async () => {
  setLegacyRules(true);
  try {
    const { repo, gateRunId } = await buildWithGateRun("gate-legacy", { legacy: true });
    fs.writeFileSync(recipeFile(repo), fs.readFileSync(recipeFile(repo), "utf8") + " ");
    const started = await tools.start_deployment.run({ run_id: gateRunId });
    assert.equal(started.environment_sha256, undefined, "started from Compose discovery, as a review always did");
    await tools.stop_deployment.run({ run_id: gateRunId, deployment_id: started.deployment_id });
  } finally {
    setLegacyRules(false);
  }
});

test("F-006 a new-rules WORKSPACE build's gate run, after a recipe edit approved again, is refused with the build's message and no Docker command runs", async () => {
  const claims = claimsOf({ steps: 2 });
  dock.setControl({ exec: execRules([...claims, "P-1.1"]), model: { services: { "web-alpha": { build: { context: "." } }, "web-beta": { build: { context: "." } } } } });
  const { ws, repos } = makeWorkspace(root, "gate-ws", ["alpha", "beta"], { stateDir });
  const run = await createNewRulesBuild(tools, root, {
    name: "gate-ws", workspace: ws, plan_opts: { steps: 2, repos: ["alpha", "beta"] },
    runtime: { checks: Object.fromEntries(claims.map((c, i) => [c, { ...checkFor(c), service: i ? "web-beta" : "web-alpha" }])) },
  });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  for (const t of ["T-1", "T-2"]) {
    const { lane } = await D.iterate(run, t, `mkdir -p src && echo ${t} > src/f${t.slice(2)}.txt`);
    await D.attest(run, lane.lane_id, t);
  }
  await D.merge(run);
  const gate = await D.call("open_wave_gate", { run_id: run.run_id });
  assert.ok(gate.gate_run_id, "the wave gate has a review run");
  fs.writeFileSync(recipeFile(repos.alpha), fs.readFileSync(recipeFile(repos.alpha), "utf8") + " ");
  recordApproval(stateDir, repos.alpha);
  const before = dock.calls().length;
  const viaBuild = await refused(tools.start_deployment.run({ run_id: run.run_id }));
  const viaGate = await refused(tools.start_deployment.run({ run_id: gate.gate_run_id }));
  assert.match(viaGate, NEW_BUILD);
  assert.equal(viaGate, viaBuild, "the gate run's message is the build's");
  assert.equal(dock.calls().length, before, "no Docker command ran");
});
