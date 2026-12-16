// On a gate run, the rendered attest prompt for an adopted finding names the receipt ids a FIXED line may cite: the
// adoption baseline and the build's merge-recorded finding check (a FIXED line without its E- id is refused).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, makeRepo, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers, read, write } from "./helpers/realign.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-aux-gate-");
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

test("a gate run's rendered attest prompt lists the baseline and merge-recorded receipt ids for FIXED", async () => {
  const repo = makeRepo(root, "auxgate", { stateDir });
  const run = await createNewRulesBuild(tools, root, { name: "auxgate", repo, plan_opts: { steps: 1 } });
  await D.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await D.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await D.attest(run, lane.lane_id, "T-1");
  await D.merge(run);
  const gateId = (await D.call("open_wave_gate", { run_id: run.run_id })).gate_run_id;

  const finding = await D.call("ledger_add", { run_id: gateId, severity: "MAJOR", description: "fixture finding", scope_kind: "requirement", scope_ref: "AC-1",
    trigger: "GET /", consequence: "wrong body", evidence: "fixture" });
  dock.setControl({ exec: execRules([...CLAIMS, "P-1.1", finding.id]) });
  const dep = await tools.start_deployment.run({ run_id: gateId });
  const baseline = await tools.run_claim_check.run({ run_id: gateId, deployment_id: dep.deployment_id, claim: finding.id, service: "web",
    argv: ["echo", `${finding.id}: ok`], expected: `${finding.id}: ok`, observation: "baseline" });
  await tools.stop_deployment.run({ run_id: gateId, deployment_id: dep.deployment_id });
  await D.call("adjudicate", { run_id: gateId, finding_id: finding.id, disposition: "ADOPTED", evidence: baseline.evidence_id });

  const state = read(run.state_file);
  const merge = state.waves.at(-1).merge;
  merge.runtime_evidence = { ...(merge.runtime_evidence ?? {}), [finding.id]: "E-feedc0de" };
  write(run.state_file, state);

  const laneName = Object.keys((await D.call("get_run", { run_id: gateId })).lanes)[0];
  const task = await D.call("assign_task", { run_id: gateId, lane: laneName, kind: "attest", finding_ids: [finding.id] });
  const prompt = fs.readFileSync(task.prompt_file, "utf8");
  assert.match(prompt, /cites the E- id of an OrbStack receipt/);
  assert.match(prompt, new RegExp(`A FIXED line cites one of ${baseline.evidence_id}, E-feedc0de verbatim`));
  assert.match(prompt, new RegExp(`ATTEST ${finding.id}: FIXED — E-feedc0de:`));
});
