// The preflight policy of a new-rules build: Verification commands are probed at preflight unless the operator gives a
// bypass reason, the policy the preflight ran under is bound to the creation, and the run records it in its state, in
// impl_status and in the report. In-process, with the fake docker standing in for Docker.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { commandClaim } from "../server/orbstack.mjs";
import {
  tmpRoot, read, makeRepo, writePlan, claimsOf, execRules, checkFor, runtimeFor, passingPreflight, createNewRulesBuild,
  installFakeDocker, drivers, refused, receiptsOf, git,
} from "./helpers/realign.mjs";
import { readPassRecord } from "../server/environment.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = tmpRoot("rt-preflight-policy-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
Object.assign(process.env, {
  HOME: path.join(root, "home"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(HERE, "..", "companions"),
});
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
const { tools } = await import("../server/review-tracker.mjs");

const VERIFY = "node --version";
const V = commandClaim(VERIFY);
const PLAN = { steps: 1, verification: [VERIFY] };
const REASON = "the base deployment cannot reach the staging database yet";
const BYPASS = { preflight_verification: false, preflight_bypass_reason: REASON };
const dock = installFakeDocker(root, { exec: execRules(claimsOf(PLAN)) });
const D = drivers(tools);

let seq = 0;
function request(name, params = {}) {
  const repo = makeRepo(root, `${name}-${++seq}`, { stateDir });
  const call = {
    plan_path: writePlan(root, `${name}-${seq}`, PLAN), repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null },
    runtime: runtimeFor(claimsOf(PLAN)), ...params,
  };
  return { repo, call };
}
const trackerOf = (repo) => path.join(repo, ".spec-ralph", "tracker.json");
const reportOf = (run) => fs.readFileSync(path.join(path.dirname(run.state_file), "report.md"), "utf8");
const refusal = async (tool, call) => {
  if (tool === "create_impl_run") return refused(tools.create_impl_run.run(call));
  const pre = await tools.preflight_impl_run.run(call);
  assert.equal(pre.ready, false, JSON.stringify(pre));
  return pre.problems.join("\n");
};
const probeExecs = (calls) => calls.filter((c) => c.sub === "exec" && c.argv?.join(" ") === checkFor(V).argv.join(" "));

test("P-14.1 a new-rules preflight and creation with preflight_verification omitted probe the Verification command and record policy qualified", async () => {
  const { repo } = request("p141");
  const build = await createNewRulesBuild(tools, root, { name: "p141", repo, plan_opts: PLAN });
  const row = build.preflight.environment.find((e) => e.kind === "verification" && e.claim === V);
  assert.ok(row, "the preflight reports the Verification command");
  assert.equal(row.disposition, "ready");
  assert.equal(probeExecs(build.preflight.dockerCalls).length, 1, "the probe ran the command's container check once");
  assert.deepEqual(read(build.state_file).preflight_verification, { policy: "qualified" });
});

test("P-14.2 a bypass without a reason is refused, and a reason without a bypass is refused", async () => {
  for (const tool of ["preflight_impl_run", "create_impl_run"]) {
    const noReason = request(`p142-none-${tool}`, { preflight_verification: false });
    assert.match(await refusal(tool, noReason.call), /preflight_bypass_reason is required to bypass verification probing/);
    assert.equal(fs.existsSync(trackerOf(noReason.repo)), false, "no run was created");
    for (const flag of [true, undefined]) {
      const stray = request(`p142-stray-${tool}`, { preflight_verification: flag, preflight_bypass_reason: REASON });
      assert.match(await refusal(tool, stray.call), /preflight_bypass_reason applies only when preflight_verification is false/);
      assert.equal(fs.existsSync(trackerOf(stray.repo)), false, "no run was created");
    }
  }
});

test("P-14.3 a creation whose verification policy differs from the preflight pass is refused, both ways", async () => {
  const probed = request("p143-probed");
  await passingPreflight(tools, root, probed.call);
  assert.equal(readPassRecord(stateDir, probed.repo)?.verification_policy, "probe", "the probed preflight's pass record names its policy");
  const bypassAfterProbe = await refused(tools.create_impl_run.run({ ...probed.call, ...BYPASS }));
  assert.match(bypassAfterProbe, /verification policy differs from the preflight pass \(preflight: probe, create: bypass\)/);
  assert.equal(fs.existsSync(trackerOf(probed.repo)), false, "no run was created after a probed preflight");

  const bypassed = request("p143-bypassed", BYPASS);
  const pre = await passingPreflight(tools, root, bypassed.call);
  assert.equal(probeExecs(pre.dockerCalls).length, 0, "a bypassed preflight probes nothing");
  assert.equal(readPassRecord(stateDir, bypassed.repo)?.verification_policy, "bypass", "the bypassed preflight's pass record names its policy");
  const { preflight_verification: _flag, preflight_bypass_reason: _reason, ...probing } = bypassed.call;
  const probeAfterBypass = await refused(tools.create_impl_run.run(probing));
  assert.match(probeAfterBypass, /verification policy differs from the preflight pass \(preflight: bypass, create: probe\)/);
  assert.equal(fs.existsSync(trackerOf(bypassed.repo)), false, "no run was created after a bypassed preflight");
});

test("P-14.4 a bypassed build records the policy and the operator's reason in run state, impl_status and the report", async () => {
  const { repo } = request("p144");
  const build = await createNewRulesBuild(tools, root, { name: "p144", repo, plan_opts: PLAN, params: BYPASS });
  assert.equal(probeExecs(build.preflight.dockerCalls).length, 0, "the bypassed preflight probed nothing");
  const expected = { policy: "bypassed", reason: REASON };
  assert.deepEqual(read(build.state_file).preflight_verification, expected);
  const status = await tools.impl_status.run({ run_id: build.run_id });
  assert.deepEqual(status.preflight_verification, expected);
  await tools.close_impl_run.run({ run_id: build.run_id, outcome: "aborted", reason: "fixture" });
  const proof = reportOf(build).split("\n## ").find((s) => s.startsWith("Proof"));
  assert.ok(proof, "the report has a Proof section");
  const lines = proof.split("\n").filter((l) => l.includes("Preflight verification:"));
  assert.equal(lines.length, 1, proof);
  assert.match(lines[0], new RegExp(`^(- )?Preflight verification: bypassed: ${REASON}$`));
});

test("P-14.5 a bypassed build still needs the container receipt of its Verification command to close complete", async () => {
  dock.setControl({ exec: execRules(claimsOf(PLAN)) });
  const { repo } = request("p145");
  const build = await createNewRulesBuild(tools, root, { name: "p145", repo, plan_opts: PLAN, params: BYPASS });
  await D.call("route_wave", { run_id: build.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await D.iterate(build, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await D.attest(build, lane.lane_id, "T-1");
  const merged = await D.merge(build);
  assert.equal(merged.all_checks_passed, true, "the host Verification command passed");
  await D.gateReview(build);
  const wave = read(build.state_file).waves.at(-1);
  assert.equal(wave.gate.status, "OPEN");
  const head = wave.merge.head_sha;
  const hostRows = (wave.merge.verification ?? []).filter((c) => c.cmd === VERIFY);
  assert.equal(hostRows.length, 1, JSON.stringify(wave.merge.verification));
  assert.deepEqual({ exit: hostRows[0].exit, timed_out: hostRows[0].timed_out, execution_status: hostRows[0].execution_status }, { exit: 0, timed_out: false, execution_status: "ran" }, JSON.stringify(hostRows[0]));

  const receipts = receiptsOf(stateDir, build.run_id).filter((r) => r.claim === V);
  assert.ok(receipts.length, "the merge recorded the Verification command's container receipt");
  for (const r of receipts) fs.rmSync(path.join(stateDir, "orbstack", build.run_id, `${r.evidence_id}.json`));

  const { completion_blockers: blockers } = await tools.impl_status.run({ run_id: build.run_id });
  assert.equal(blockers.length, 1, JSON.stringify(blockers));
  assert.ok(blockers[0].includes(V), blockers[0]);
  const message = await refused(tools.close_impl_run.run({ run_id: build.run_id, outcome: "complete", reason: "fixture" }));
  assert.equal(message, `complete refused: ${blockers[0]}`);

  const started = await tools.start_deployment.run({ run_id: build.run_id });
  try {
    const receipt = await tools.run_claim_check.run({ run_id: build.run_id, deployment_id: started.deployment_id, claim: V, ...checkFor(V) });
    assert.equal(receipt.outcome, "verified");
    const [recorded] = receiptsOf(stateDir, build.run_id).filter((r) => r.claim === V && r.evidence_id === receipt.evidence_id);
    assert.ok(recorded, "the replacement receipt is on disk");
    assert.deepEqual(Object.values(recorded.source.heads), [head], JSON.stringify(recorded.source));
  } finally {
    await tools.stop_deployment.run({ run_id: build.run_id, deployment_id: started.deployment_id });
  }
  assert.equal(git(repo, "rev-parse", read(build.state_file).integration_branch), head, "the receipt was recorded on the same head");
  assert.deepEqual((await tools.impl_status.run({ run_id: build.run_id })).completion_blockers, []);
  const closed = await tools.close_impl_run.run({ run_id: build.run_id, outcome: "complete", reason: "fixture" });
  assert.equal(closed.outcome, "complete");
});

test("passingPreflight answers a claim's probe with the response it is given: a red-on-base tsc log is baseline-captured", async () => {
  const { repo, call } = request("probes");
  const log = "src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.\nFound 1 error.\n";
  const pre = await passingPreflight(tools, root, call, { probes: { [V]: { exit: 2, output: log } } });
  const row = pre.environment.find((e) => e.kind === "verification" && e.claim === V);
  assert.equal(row.disposition, "baseline-captured", JSON.stringify(row));
  assert.equal(fs.existsSync(trackerOf(repo)), false);
});
