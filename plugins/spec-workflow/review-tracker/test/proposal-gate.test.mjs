import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import {
  createNewRulesBuild, drivers, execRules, git, installFakeDocker, makeRepo,
  read, tmpRoot, write, writePlan,
} from "./helpers/realign.mjs";
import { commandClaim } from "../server/orbstack.mjs";

const root = tmpRoot("rt-proposal-gate-");
const stateDir = path.join(root, "state");
after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
const { tools } = await import("../server/review-tracker.mjs");

test("new builds require proposal evidence, retain selected work, and reuse a blocked proposal", async () => {
  installFakeDocker(root, { exec: execRules(["AC-1"]) });
  const repo = makeRepo(root, "fixture", { stateDir });
  const plan_opts = { steps: 1 };
  const plan = writePlan(root, "fixture", plan_opts);
  const dry = await tools.preflight_impl_run.run({
    repo, plan_path: plan, path_env: process.env.PATH,
    discretionary_wave_budget: 1, qa_mcp_servers: { playwright: null },
  });
  assert.equal(dry.ready, false);
  assert.match(dry.problems.join("\n"), /discretionary_wave_budget must be zero/);

  const run = await createNewRulesBuild(tools, root, { repo, plan, plan_opts });
  const route = (...candidates) => tools.route_wave.run({ run_id: run.run_id, candidates });
  const unattended = (enabled) => tools.set_unattended.run({ run_id: run.run_id, unattended: enabled });
  const bare = { title: "Address a review suggestion", ac_refs: ["AC-1"], rationale: "A reviewer suggested this work." };
  const selected = {
    ...bare, depends_on: ["T-1"],
    operator_decision: { decision_ref: "operator selection 1", reason: "Fix this issue in this build." },
  };

  await assert.rejects(route({ new: selected }, { new: bare }), /give exactly one/);
  assert.equal(read(run.state_file).tasks.length, 1);
  unattended(true);
  await assert.rejects(route({ new: selected }), /attended session/);
  assert.equal(read(run.state_file).tasks.length, 1);

  unattended(false);
  assert.equal((await route({ new: selected })).routed, false);
  assert.equal(read(run.state_file).tasks.length, 2);
  unattended(true);
  const result = await route({ task_id: "T-1" }, { new: selected });
  assert.equal(result.routed, true);
  const tasks = tools.impl_status.run({ run_id: run.run_id }).tasks;
  assert.equal(tasks.length, 2);
  assert.deepEqual(tasks.find(({ id }) => id === "T-2").operator_decision, selected.operator_decision);
});

test("failed approved merge checks authorize a repair only on their recorded integration revision", async () => {
  const command = "test ! -f unexpected";
  const claim = commandClaim(command);
  const plan_opts = { steps: 1, verification: [command] };
  installFakeDocker(root, { exec: execRules(["AC-1", claim]) });
  const repo = makeRepo(root, "failed-check", { stateDir });
  const run = await createNewRulesBuild(tools, root, { name: "failed-check", repo, plan_opts, params: { review_contract_version: 0 } });
  const d = drivers(tools);
  const route = (...candidates) => d.call("route_wave", { run_id: run.run_id, candidates });
  await route({ task_id: "T-1" });
  const { lane } = await d.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt && touch unexpected");
  await d.attest(run, lane.lane_id, "T-1");
  await d.merge(run);
  d.gateOpen(run);

  const status = d.call("impl_status", { run_id: run.run_id });
  const merge = status.waves.at(-1).merge;
  assert.deepEqual(merge.failed_approved_checks, [{ claim }]);
  const fix = { title: "Restore verification", rationale: "Remove the unexpected file.", ac_refs: [] };
  const propose = (evidence) => route({ new: { ...fix, failed_check: evidence } });
  await assert.rejects(propose({ claim: "AC-1", revision: merge.head_sha }), /one failed approved check/);
  await assert.rejects(propose({ claim, revision: "stale" }), /latest recorded merge revision/);
  const repair = status.tasks.find(({ source }) => source === "verification");
  await assert.rejects(propose({ claim, revision: merge.head_sha }), new RegExp(`route existing repair ${repair.id}`));

  // Exercise the fallback when no current task owns the recorded failure.
  const state = read(run.state_file);
  state.tasks = state.tasks.filter(({ id }) => id !== repair.id);
  write(run.state_file, state);
  git(repo, "update-ref", `refs/heads/${state.integration_branch}`, state.base_sha);
  await assert.rejects(propose({ claim, revision: merge.head_sha }), /integration revision changed/);
  git(repo, "update-ref", `refs/heads/${state.integration_branch}`, merge.head_sha);
  assert.equal((await propose({ claim, revision: merge.head_sha })).routed, true);
  assert.deepEqual(read(run.state_file).tasks.at(-1).local_checks, [{ ac: null, cmd: command }]);
});

test("an adopted minor finding can be recorded after a passing merge without another wave", async () => {
  const docker = installFakeDocker(root, { exec: execRules(["AC-1"]) });
  const repo = makeRepo(root, "optional", { stateDir });
  const run = await createNewRulesBuild(tools, root, { name: "optional", repo, plan_opts: { steps: 1 } });
  const d = drivers(tools);
  const run_id = run.run_id;
  await d.call("route_wave", { run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await d.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await d.attest(run, lane.lane_id, "T-1");
  await d.merge(run);

  const finding = await adoptWaveFinding(d, docker, run, {
    severity: "MINOR", description: "An optional improvement for an uncommon input.",
  });
  const gate = await d.gateReview(run);
  assert.deepEqual(gate.new_tasks, []);
  assert.equal(gate.discretionary.find(({ finding_id }) => finding_id === finding.id).disposition, "deferred");
  await assert.rejects(d.call("route_wave", { run_id, candidates: [{ new: {
    title: "Optional repair", rationale: "Handle the uncommon input.", ac_refs: [], covers_findings: [finding.id],
  } }] }), /not an unresolved adopted Must Fix/);
  const file = path.join(root, "optional.known-issues.md");
  write(file, "| KI-1 | gate w1 | Uncommon input | unknown | Handle it if needed | open |\n");
  d.call("record_build_known_issue", {
    run_id, expected_revision: read(run.state_file).revision, finding_id: finding.id, known_issue_id: "KI-1",
    trigger: "Uncommon input", consequence: "Less helpful output", signal: "unknown",
    reason: "Optional improvement", owner: "operator", evidence: "Wave 1 review",
  });
  await d.call("close_impl_run", { run_id, outcome: "complete" });
  const state = read(run.state_file);
  assert.equal(state.outcome, "complete");
  assert.equal(state.wave, 1);
});

async function adoptWaveFinding(d, docker, run, report) {
  const { gate_run_id } = await d.call("open_wave_gate", { run_id: run.run_id });
  const finding = d.call("ledger_add", { run_id: gate_run_id, ...report });
  docker.setControl({ exec: execRules(["AC-1", finding.id]) });
  const deploy = await d.call("start_deployment", { run_id: gate_run_id });
  const evidence = await d.call("run_claim_check", {
    run_id: gate_run_id, deployment_id: deploy.deployment_id, claim: finding.id, service: "web",
    argv: ["echo", `${finding.id}: ok`], expected: `${finding.id}: ok`, observation: report.description,
  });
  await d.call("stop_deployment", { run_id: gate_run_id, deployment_id: deploy.deployment_id });
  d.call("adjudicate", {
    run_id: gate_run_id, finding_id: finding.id, disposition: "ADOPTED", evidence: evidence.evidence_id,
  });
  return finding;
}

test("an adopted Must Fix creates one task and remains visible when the cap is reached", async () => {
  const docker = installFakeDocker(root, { exec: execRules(["AC-1"]) });
  const repo = makeRepo(root, "required", { stateDir });
  const run = await createNewRulesBuild(tools, root, {
    name: "required", repo, plan_opts: { steps: 1 }, params: { wave_cap: 1 },
  });
  const d = drivers(tools);
  const run_id = run.run_id;
  await d.call("route_wave", { run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await d.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await d.attest(run, lane.lane_id, "T-1");
  await d.merge(run);
  const finding = await adoptWaveFinding(d, docker, run, {
    severity: "MAJOR", description: "The required output is wrong.", scope_kind: "requirement", scope_ref: "AC-1",
    trigger: "Read the output", consequence: "Wrong value", evidence: "Fixture review",
  });
  const first = await d.gateReview(run);
  assert.equal(first.new_tasks.length, 1);
  const repeated = d.call("record_wave_gate", { run_id });
  assert.deepEqual(repeated.new_tasks, []);
  await assert.rejects(d.call("close_impl_run", { run_id, outcome: "complete" }), /complete refused/);
  const closed = await d.call("close_impl_run", { run_id, outcome: "wave_cap" });
  assert.equal(closed.outcome, "wave_cap");
  assert.equal(closed.unresolved.length, 1);
  assert.match(closed.unresolved[0], new RegExp(finding.id));
});
