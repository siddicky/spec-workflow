// A container check that passed on the lane and fails on the merged head is a failing merge check: it is recorded, retried,
// then repaired by a task that proves the claim again. It used to refuse the record for good, with abort as the only way on.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { makeRepo, createNewRulesBuild, installFakeDocker, drivers, execRules, read, write } from "./helpers/realign.mjs";

const env = setupTestEnv("rt-machine-mc-");
after(env.cleanup);
const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const model = { services: { web: { build: { context: "." } } } };
const good = { model, exec: execRules(["AC-1"]) };
const bad = { model, exec: [{ when: "echo AC-1: ok", stdout: "wrong\n", status: 1 }] };
const dock = installFakeDocker(env.root, good);
const executor = (text) => {
  const script = path.join(env.root, `exec-${text}.sh`);
  write(script, `#!/bin/sh\nmkdir -p src\necho ${text} >> src/f1.txt\n`);
  fs.chmodSync(script, 0o755);
  return script;
};

test("a container failure on the merged head is recorded, retried, repaired, and the build completes", async () => {
  dock.setControl(good);
  const repo = makeRepo(env.root, "merge-container", { stateDir: env.stateDir });
  const run = await createNewRulesBuild(tools, env.root, { name: "merge-container", repo, plan_opts: { steps: 1 } });
  const id = { run_id: run.run_id };
  await D.call("route_wave", { ...id, candidates: ["T-1"] });
  const first = await D.iterate(run, "T-1", executor("one"));
  await D.attest(run, first.lane.lane_id, "T-1");

  dock.setControl(bad);
  let merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, false);
  assert.deepEqual(merged.failing.map((f) => [f.kind, f.ac, f.cmd]), [["container", "AC-1", "test -f src/f1.txt"]]);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(merged.new_tasks, []);
    const again = await D.call("retry_wave_verification", id);
    await D.runShellAsync(again.command);
    merged = await D.call("record_wave_merge", id);
  }
  assert.deepEqual(merged.new_tasks, ["T-2"]);
  const state = read(run.state_file);
  assert.deepEqual(state.waves[0].merge.failed_approved_checks, [{ claim: "AC-1", ac: "AC-1", cmd: "test -f src/f1.txt" }]);
  const repair = state.tasks.find((t) => t.id === "T-2");
  assert.deepEqual([repair.container_claim, repair.ac_refs, repair.local_checks], ["AC-1", ["AC-1"], [{ ac: "AC-1", cmd: "test -f src/f1.txt" }]]);
  await D.gateReview(run);
  await assert.rejects(async () => D.call("close_impl_run", { ...id, outcome: "complete" }), /failing checks|still open/);

  await D.call("route_wave", { ...id, candidates: ["T-2"] });
  const failed = await D.iterate(run, "T-2", executor("two"));
  assert.equal(failed.rec.lane_status, "checking", "the repair lane runs the claim on its own head");
  dock.setControl(good);
  const fixed = await D.iterate(run, "T-2", executor("three"));
  assert.equal(fixed.rec.lane_status, "attesting", JSON.stringify(fixed.rec));
  await D.attest(run, fixed.lane.lane_id, "T-2");
  merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged));
  await D.gateReview(run);
  assert.equal((await D.call("close_impl_run", { ...id, outcome: "complete" })).outcome, "complete");
});

test("a claim that is only unproven on the merged head still refuses the record", async () => {
  dock.setControl(good);
  const repo = makeRepo(env.root, "merge-unproven", { stateDir: env.stateDir });
  const run = await createNewRulesBuild(tools, env.root, { name: "merge-unproven", repo, plan_opts: { steps: 1 } });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  const { lane } = await D.iterate(run, "T-1", executor("one"));
  await D.attest(run, lane.lane_id, "T-1");
  // the recipe is approved again with other content: no receipt counts any more
  dock.setControl({ model, exec: [{ when: "echo AC-1: ok", stdout: "AC-1: ok\n", status: 0 }], up: { status: 1 } });
  const state = read(run.state_file);
  state.environment = { ...state.environment, environment_sha256: "0".repeat(64), repos: undefined };
  write(run.state_file, state);
  await assert.rejects(() => D.merge(run), (err) => /approved|OrbStack/.test(err.message));
  assert.equal(read(run.state_file).waves[0].merge, null);
});
