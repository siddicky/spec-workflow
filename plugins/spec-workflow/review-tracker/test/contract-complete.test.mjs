import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  initContractEnv,
  makeRepo,
  installFakeDocker,
  createNewRulesBuild,
  execRules,
  runtimeFor,
  drivers,
  read,
  write,
  refused,
  specText,
  contractPlanText,
  outsideRunner,
  runShellOutsideRunner,
} from "./helpers/contract-fixture.mjs";
import * as OR from "../server/orchestration.mjs";

const { root, stateDir } = initContractEnv("rt-contract-complete-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const call = D.call;

let seq = 0;
function freshDir(label) {
  const dir = path.join(root, `${label}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const iterateOutside = (run, taskId, executor) => outsideRunner(() => D.iterate(run, taskId, executor));
const mergeOutside = (run) => outsideRunner(() => D.merge(run));
const retryVerificationOutside = async (run) => {
  const retried = await call("retry_wave_verification", { run_id: run.run_id });
  runShellOutsideRunner(retried.command);
  return call("record_wave_merge", { run_id: run.run_id });
};

async function setupFailingMergeBuild(label) {
  const dir = freshDir(label);
  const claims = ["AC-1", "AC-2", "P-1.1", "P-1.2", "P-2.1"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  const cmd1 = "test -f src/a.mjs && test ! -f src/break.txt";
  const cmd2 = "test -f src/b.mjs";

  write(
    planFile,
    contractPlanText({
      steps: [
        { n: 1, files: ["src/a.mjs"] },
        { n: 2, files: ["src/b.mjs"] },
      ],
      acs: [
        { ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: cmd1 },
        { ac: "AC-2", step: 2, tag: "[static_assertion] [new]", cmd: cmd2 },
      ],
      pins: [
        "P-1.1 [AC-1.E1] src/a.mjs exists without break marker",
        "P-1.2 [AC-1.I1] invariant holds without break marker",
        "P-2.1 [AC-2.E1] src/b.mjs exists",
      ],
    }),
  );
  write(
    path.join(dir, "build.md"),
    specText([
      {
        ac: "AC-1",
        contract: {
          ensures: { E1: "src/a.mjs exists" },
          invariants: { I1: "no break marker" },
        },
      },
      {
        ac: "AC-2",
        contract: { ensures: { E1: "src/b.mjs exists" } },
      },
    ]),
  );

  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, runtime: runtimeFor(claims) });
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  const it1 = await iterateOutside(run, "T-1", "mkdir -p src && echo ok > src/a.mjs");
  const it2 = await iterateOutside(run, "T-2", "mkdir -p src && echo ok > src/b.mjs && echo break > src/break.txt");
  await D.attest(run, it1.lane.lane_id, "T-1", "FIXED");
  await D.attest(run, it2.lane.lane_id, "T-2", "FIXED");
  const m1 = await mergeOutside(run);
  assert.equal(m1.all_checks_passed, false);
  while (read(run.state_file).waves.at(-1).verification_retry) {
    await retryVerificationOutside(run);
  }
  D.gateOpen(run);
  return run;
}

test("P-7.1 failing merge refuses complete listing violated obligations", async () => {
  const run = await setupFailingMergeBuild("p71-fail");
  const err = await refused(call("close_impl_run", { run_id: run.run_id, outcome: "complete" }));
  assert.match(err, /contract obligations outstanding:/);
  assert.match(err, /AC-1\.E1 \(violated\)/);
  assert.match(err, /AC-1\.I1 \(violated\)/);
});

test("P-7.2 failing merge adds one contract obligations next hint that produces no next_actions", async () => {
  const run = await setupFailingMergeBuild("p72-hint");
  const stFail = await call("impl_status", { run_id: run.run_id });
  const contractHints = stFail.next.filter((h) => h.startsWith("contract obligations outstanding:"));
  assert.equal(contractHints.length, 1, JSON.stringify(stFail.next));
  assert.ok(contractHints[0].includes("AC-1.E1"));
  assert.ok(contractHints[0].includes("AC-1.I1"));
  assert.deepEqual(
    OR.nextActions(run.run_id, contractHints),
    [],
    "contract hint must produce no action",
  );
  const withoutContract = stFail.next.filter((h) => !h.startsWith("contract obligations outstanding:"));
  assert.deepEqual(
    stFail.next_actions,
    OR.nextActions(run.run_id, withoutContract),
  );
});

test("P-7.3 repair wave clears contract obligations blocker and complete succeeds", async () => {
  const run = await setupFailingMergeBuild("p73-repair");
  const repairTask = read(run.state_file).tasks.find((t) => t.source === "verification" && t.status === "pending");
  assert.ok(repairTask, "failing merge created a verification repair task");
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: repairTask.id }] });
  const itRep = await iterateOutside(run, repairTask.id, "rm -f src/break.txt");
  await D.attest(run, itRep.lane.lane_id, repairTask.id, "FIXED");
  const m2 = await mergeOutside(run);
  assert.equal(m2.all_checks_passed, true);
  D.gateOpen(run);

  const stPass = await call("impl_status", { run_id: run.run_id });
  assert.equal(stPass.completion_blockers.some((b) => /contract obligation/i.test(b)), false);
  assert.deepEqual(stPass.completion_blockers, []);
  const closed = await call("close_impl_run", { run_id: run.run_id, outcome: "complete" });
  assert.equal(closed.outcome, "complete");
});

test("P-7.1 review-verified clause without accepted attestation is the first complete blocker", async () => {
  const dir = freshDir("p71-review");
  const claims = ["AC-1", "P-1.1", "P-1.2"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  const cmd = "test -f src/a.mjs";

  write(
    planFile,
    contractPlanText({
      steps: [{ n: 1, files: ["src/a.mjs"] }],
      acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd }],
      pins: [
        "P-1.1 [AC-1.E1] src/a.mjs exists",
        "P-1.2 [AC-1.E2] design reviewed",
      ],
    }),
  );
  write(
    path.join(dir, "build.md"),
    specText([
      {
        ac: "AC-1",
        contract: {
          ensures: { E1: "src/a.mjs exists", E2: "design reviewed" },
          verify: { E2: "review" },
        },
      },
    ]),
  );

  const run = await createNewRulesBuild(tools, dir, {
    repo,
    plan: planFile,
    runtime: runtimeFor(claims),
    params: { lane_iter_cap: 1 },
  });
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const it1 = await iterateOutside(run, "T-1", "mkdir -p src && echo ok > src/a.mjs");
  const att = await D.attest(run, it1.lane.lane_id, "T-1", "PARTIAL");
  assert.equal(att.lane_status, "returned");
  await mergeOutside(run);
  D.gateOpen(run);

  await call("resolve_task", { run_id: run.run_id, task_id: "T-1", resolution: "accepted", reason: "land without FIXED" });
  await call("route_wave", { run_id: run.run_id, candidates: [] });
  const m2 = await mergeOutside(run);
  assert.equal(m2.all_checks_passed, true);
  D.gateOpen(run);

  const status = await call("impl_status", { run_id: run.run_id });
  assert.equal(status.contract_obligations.find((o) => o.id === "AC-1.E1").status, "satisfied");
  assert.equal(status.contract_obligations.find((o) => o.id === "AC-1.E2").status, "operator_accepted");
  assert.equal(status.completion_blockers[0], "contract obligations outstanding: AC-1.E2 (operator_accepted)");

  const err = await refused(call("close_impl_run", { run_id: run.run_id, outcome: "complete" }));
  assert.equal(err, "complete refused: contract obligations outstanding: AC-1.E2 (operator_accepted)");
});

test("P-7.4 next_actions is unchanged by the contract hint while a lane is running or held by a plan hold", async () => {
  const dir = freshDir("p74");
  const claims = ["AC-1", "P-1.1"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir });
  const planFile = path.join(dir, "build.plan.md");
  const cmd = "test -f src/a.mjs";

  write(
    planFile,
    contractPlanText({
      steps: [{ n: 1, files: ["src/a.mjs"] }],
      acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd }],
      pins: ["P-1.1 [AC-1.E1] src/a.mjs exists"],
    }),
  );
  write(
    path.join(dir, "build.md"),
    specText([{ ac: "AC-1", contract: { ensures: { E1: "src/a.mjs exists" } } }]),
  );

  const run = await createNewRulesBuild(tools, dir, {
    repo,
    plan: planFile,
    runtime: runtimeFor(claims),
    params: { plan_adherence: true },
  });
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
  const assigned = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });

  const runningStatus = await call("impl_status", { run_id: run.run_id });
  assert.ok(runningStatus.next.some((h) => h.startsWith("contract obligations outstanding:")));
  const runningWithout = runningStatus.next.filter((h) => !h.startsWith("contract obligations outstanding:"));
  assert.deepEqual(runningStatus.next_actions, OR.nextActions(run.run_id, runningWithout));
  assert.equal(
    runningStatus.next_actions.some((a) => a.tool === "route_wave" || a.tool === "assign_wave_merge"),
    false,
  );

  await outsideRunner(async () => {
    const { spawnSync } = await import("node:child_process");
    const ran = spawnSync("/bin/sh", ["-c", assigned.command], {
      encoding: "utf8",
      timeout: 120000,
      env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: "mkdir -p src && echo ok > src/a.mjs" },
    });
    assert.equal(ran.status, 0, ran.stderr);
  });
  await call("record_lane_iteration", { run_id: run.run_id, lane_id: assigned.lane_id });
  const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: assigned.lane_id });
  write(at.output_file, "PLAN: DEVIATES — used a different module\nATTEST T-1: FIXED — checks pass\n");
  const recAt = await call("record_lane_attest", { run_id: run.run_id, lane_id: assigned.lane_id });
  assert.equal(recAt.lane_status, "held");

  const heldStatus = await call("impl_status", { run_id: run.run_id });
  assert.ok(heldStatus.next.some((h) => h.startsWith("contract obligations outstanding:")));
  const heldWithout = heldStatus.next.filter((h) => !h.startsWith("contract obligations outstanding:"));
  assert.deepEqual(heldStatus.next_actions, OR.nextActions(run.run_id, heldWithout));
  assert.equal(
    heldStatus.next_actions.some((a) => a.tool === "route_wave" || a.tool === "assign_wave_merge"),
    false,
  );
});
