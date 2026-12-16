import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { claimCheckCeiling, claimCheckProblem } from "../server/orbstack.mjs";
import { prewarmServiceSteps } from "../server/runtime-proof-batch.mjs";
import { checkFor, drivers, execRules, installFakeDocker, makeRepo, passingPreflight, read, tmpRoot, write, writePlan } from "./helpers/realign.mjs";

test("the configured ceiling bounds claim requests without changing their default", () => {
  const command = { claim: "AC-1", service: "web", argv: ["node", "--test"], expected: "checked", observation: "candidate tested" };
  assert.equal(claimCheckProblem(command, 3600), null);
  assert.equal(claimCheckProblem({ ...command, timeout_sec: 3600 }, 3600), null);
  assert.match(claimCheckProblem({ ...command, timeout_sec: 3601 }, 3600), /3600/);
  assert.match(claimCheckProblem({ ...command, timeout_sec: 601 }), /600/);
  assert.match(claimCheckProblem({ ...command, timeout_sec: 0 }, 3600), /3600/);
});

test("only a missing ceiling inherits the longest saved check or manual procedure", () => {
  const runtime = {
    checks: { "AC-1": { timeout_sec: 1800 }, "AC-2": { timeout_sec: 700 } },
    manual_checks: { "AC-3": "inspect", "AC-4": { timeout_sec: 2400 } },
  };
  assert.equal(claimCheckCeiling({ runtime }), 2400);
  assert.equal(claimCheckCeiling({ runtime, claim_check_ceiling_sec: 600 }), 600);
  assert.equal(claimCheckCeiling({ runtime: { checks: { "AC-1": {} } } }), 600);
  assert.equal(claimCheckCeiling({}), 600);
});

test("short legacy checks preserve the 600-second allowance for later finding checks", () => {
  const runtime = { checks: { "AC-1": { timeout_sec: 180 } } };
  const ceiling = claimCheckCeiling({ runtime });
  const finding = { claim: "F-001", ...checkFor("F-001") };
  assert.equal(ceiling, 600);
  assert.equal(claimCheckProblem({ ...finding, timeout_sec: 600 }, ceiling), null);
  assert.match(claimCheckProblem({ ...finding, timeout_sec: 601 }, ceiling), /through 600/);
  assert.equal(claimCheckCeiling({ runtime, claim_check_ceiling_sec: 180 }), 180);
});

test("Vitest batches scale up to the higher of 900 seconds and the run ceiling while solo retries keep the check timeout", async () => {
  for (const [files, timeoutSec, ceiling, expectedBatch] of [
    [2, 1800, 1800, 1800],
    [8, 120, 600, 240],
    [8, 120, 180, 240],
    [24, 120, 600, 720],
    [26, 120, 600, 780],
    [40, 120, 600, 900],
    [40, 120, 1000, 1000],
    [40, 120, 1800, 1200],
  ]) {
    const timeouts = [];
    await prewarmServiceSteps({
      service: "web", fingerprint: "fixture", batch: new Map(), timeoutSec, ceiling,
      steps: Array.from({ length: files }, (_, i) => ({ kind: "vitest", cwd: "/app", file: `${i}.test.ts` })),
      execInService: async (_argv, timeout) => {
        timeouts.push(timeout);
        return { stdout: "", exitCode: 1 };
      },
    });
    assert.deepEqual(timeouts, [expectedBatch, ...Array(files).fill(timeoutSec)]);
  }
});

test("new builds require an explicit ceiling for long checks and legacy builds keep their stored timeout", async (t) => {
  const root = tmpRoot("rt-claim-ceiling-");
  const stateDir = path.join(root, "state");
  const env = {
    HOME: root, REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: path.resolve(import.meta.dirname, "../companions"),
  };
  const saved = { ...process.env };
  t.after(() => {
    for (const key of [...Object.keys(env), "PATH"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  Object.assign(process.env, env);
  const { tools } = await import("../server/review-tracker.mjs");
  const d = drivers(tools);
  const docker = installFakeDocker(root, { exec: execRules(["AC-1"]) });
  const repo = makeRepo(root, "fixture", { stateDir });
  const check = { ...checkFor("AC-1"), timeout_sec: 1800 };
  const request = {
    repo, plan_path: writePlan(root, "fixture", { steps: 1 }), path_env: process.env.PATH,
    runtime: { checks: { "AC-1": check } }, qa_mcp_servers: { playwright: null },
  };
  for (const args of [request, { ...request, claim_check_ceiling_sec: 1799 }]) {
    const pre = await tools.preflight_impl_run.run(args);
    assert.equal(pre.ready, false);
    const problem = /runtime\.checks\[AC-1\].*timeout_sec.*claim_check_ceiling_sec/;
    assert.match(pre.problems.join("\n"), problem);
    await assert.rejects(tools.create_impl_run.run(args), problem);
  }
  assert.equal(docker.calls().length, 0);
  const valid = { ...request, claim_check_ceiling_sec: 1800 };
  await passingPreflight(tools, root, valid);
  const run = await tools.create_impl_run.run(valid);
  const state = read(run.state_file);
  assert.equal(state.claim_check_ceiling_sec, 1800);
  delete state.claim_check_ceiling_sec;
  write(run.state_file, state);
  assert.equal((await tools.preflight_impl_run.run(request)).resume, run.run_id);
  assert.equal((await tools.create_impl_run.run(request)).run_id, run.run_id);
  await d.call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const { lane } = await d.iterate(run, "T-1", "mkdir -p src && echo 1 > src/f1.txt");
  await d.attest(run, lane.lane_id, "T-1");
  await d.assignMerge(run);
  const pending = read(run.state_file);
  assert.equal(pending.claim_check_ceiling_sec, undefined);
  write(run.state_file, { ...pending, claim_check_ceiling_sec: 600 });
  const before = docker.calls().length;
  await assert.rejects(d.call("record_wave_merge", { run_id: run.run_id }), /through 600/);
  assert.equal(docker.calls().length, before, "an invalid batch must not execute");
  write(run.state_file, pending);
  await d.call("record_wave_merge", { run_id: run.run_id });
  const { gate_run_id } = await d.call("open_wave_gate", { run_id: run.run_id });
  const { deployment_id } = await d.call("start_deployment", { run_id: gate_run_id });
  const args = { run_id: gate_run_id, deployment_id, claim: "AC-1", ...check };
  try {
    assert.equal((await d.call("run_claim_check", args)).outcome, "verified");
    await assert.rejects(d.call("run_claim_check", { ...args, timeout_sec: 1801 }), /through 1800/);
  } finally {
    await d.call("stop_deployment", { run_id: gate_run_id, deployment_id });
  }
});

test("preflight measures mapped commands and refuses a missing container tool", async (t) => {
  const { runEnvironmentPreflight } = await import("../server/env-preflight.mjs");
  const root = tmpRoot("rt-verification-preflight-");
  const originalPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = originalPath;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const stateDir = path.join(root, "state");
  const docker = installFakeDocker(root, { exec: [
    { when: "node --test checks.mjs", status: 1, stdout: "# tests 1\n# pass 0\n# fail 1\n" },
    { when: "make check", status: 127, stderr: "make: command not found\n" },
  ] });
  const repo = makeRepo(root, "fixture", { stateDir });
  const definition = (argv) => ({ service: "web", argv, expected: "check complete", observation: "check ran", timeout_sec: 700 });
  const result = await runEnvironmentPreflight({
    repos: { repo }, stateDir, pathEnv: process.env.PATH, claimCeiling: 3600,
    verification: [
      { cmd: "node --test checks.mjs", definition: definition(["node", "--test", "checks.mjs"]) },
      { cmd: "make check", definition: definition(["make", "check"]) },
    ],
  });
  assert.equal(result.ok, false);
  const [baseline, missing] = result.environment.filter(({ kind }) => kind === "verification");
  assert.equal(baseline.ok, true);
  assert.match(baseline.detail, /baseline-captured/);
  assert.equal(baseline.timeout_sec, 700);
  assert.equal(Number.isInteger(baseline.duration_ms), true);
  assert.equal(missing.exit, 127);
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /tool or script cannot run/);
  assert.ok(docker.calls().some(({ sub }) => sub === "down"));
});
